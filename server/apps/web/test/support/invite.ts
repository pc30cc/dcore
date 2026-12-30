import { all, attr, byTag, textOf, type Element } from './html';

interface FakeElement {
  textContent: string;
  hidden: boolean;
  className: string;
  href: string;
  rel: string;
  attrs: Record<string, string>;
  children: FakeElement[];
  onclick: (() => void) | null;
  appendChild(child: FakeElement): FakeElement;
  setAttribute(name: string, value: string): void;
}

export interface InviteRun {
  lang: string;
  dir: string;
  title: string;
  /** The code shown, or '' when its line stays hidden. */
  code: string;
  lead: boolean;
  missing: boolean;
  soon: boolean;
  stores: { store: string | undefined; href: string; text: string }[];
  opens: { href: string; text: string }[];
  /** What to do, a step each; none while they stay hidden. */
  steps: string[];
  /** What stands over the code. */
  label: () => string;
  /** The name of the button that copies the code, or undefined while it stays hidden. */
  copy: () => string | undefined;
  press: () => void;
}

/** What the browser gives the page beside its language: a clipboard, where it has one. */
export interface Browser {
  userAgent: string;
  clipboard?: { writeText(text: string): Promise<void> };
}

function element(hidden = false): FakeElement {
  return {
    textContent: '',
    hidden,
    className: '',
    href: '',
    rel: '',
    attrs: {},
    children: [],
    onclick: null,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
  };
}

/**
 * Runs the built invite page's script against the page's own elements (each
 * `data-invite` one, hidden as the HTML has it) for a visitor at `path` with
 * the browser's `languages`, `userAgent` and clipboard, and reads what it left.
 */
export function runInvite(page: Element, path: string, languages: readonly string[], browser: string | Browser): InviteRun {
  const scripts = byTag(page, 'script').map((script) => textOf({ ...script, tag: 'div' }));
  if (scripts.length !== 1) throw new Error(`the invite page has ${scripts.length} scripts`);
  const elements = new Map<string, FakeElement>();
  for (const node of all(page, (e) => e.attrs.has('data-invite'))) {
    elements.set(attr(node, 'data-invite') ?? '', element(node.attrs.has('hidden')));
  }
  const root = { lang: '', dir: '' };
  const document = {
    documentElement: root,
    title: '',
    querySelector(selector: string): FakeElement | null {
      const name = /^\[data-invite="([^"]+)"\]$/.exec(selector)?.[1];
      return name === undefined ? null : (elements.get(name) ?? null);
    },
    createElement: () => element(),
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own script, as built
  const run = new Function('document', 'location', 'navigator', scripts[0]!) as (document: unknown, location: unknown, navigator: unknown) => void;
  run(document, { pathname: path }, { languages, ...(typeof browser === 'string' ? { userAgent: browser } : browser) });
  const get = (name: string): FakeElement => {
    const found = elements.get(name);
    if (found === undefined) throw new Error(`no data-invite="${name}" on the page`);
    return found;
  };
  const links = (name: string) => get(name).children.map((li) => li.children[0]!);
  return {
    lang: root.lang,
    dir: root.dir,
    title: document.title,
    code: get('code-box').hidden ? '' : get('code').textContent,
    lead: !get('lead').hidden,
    missing: !get('missing-box').hidden,
    soon: !get('soon').hidden,
    stores: links('stores').map((a) => ({ store: a.attrs['data-store'], href: a.href, text: a.textContent })),
    opens: get('opens-box').hidden ? [] : links('opens').map((a) => ({ href: a.href, text: a.textContent })),
    steps: get('steps').hidden ? [] : get('steps').children.map((li) => li.textContent),
    label: () => get('code-label').textContent,
    copy: () => (get('copy').hidden ? undefined : get('copy').attrs['aria-label']),
    press: () => get('copy').onclick?.(),
  };
}
