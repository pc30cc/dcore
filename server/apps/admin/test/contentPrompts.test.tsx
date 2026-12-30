import { OPENER_IDEAS_DEFAULT, type AdminConfigItem, type AdminPrompt, type LocalizedTexts } from '@app/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { v } from './appFixtures';
import { prompt } from './contentFixtures';
import { adminWith, fakeApi, problem, renderPanel, resetPanel, signInAs, wholeText, type Call } from './panel';

const writer = adminWith(['content.read', 'content.write'], ['admin']);
const reader = adminWith(['content.read'], ['marketing']);

const PROMPTS: AdminPrompt[] = [
  prompt(1),
  prompt(2, { texts: { fa: 'یک عادت کوچک که دوستش دارم', en: 'A small habit I love' } }),
  prompt(3, { texts: { fa: 'آخرین کتابی که خواندم', en: 'The last book I read', tr: 'Son okuduğum kitap' }, active: false }),
  prompt(4, { kind: 'voice', texts: { en: 'Hear me: one sentence about me' } }),
];

/** The opening question's two settings as the API reads them; suggestions never saved have no value. */
const openerItem = (enabled = true, version = v('opener')): AdminConfigItem => ({ key: 'profile.opener', value: { enabled }, version, write: 'content.write', updatedAt: null, updatedBy: null });
const ideasItem = (value: readonly LocalizedTexts[] | null = null, version = v('ideas')): AdminConfigItem => ({
  key: 'profile.opener_ideas',
  value,
  version,
  write: 'content.write',
  updatedAt: null,
  updatedBy: null,
});

function promptsApi(extra: Record<string, Parameters<typeof fakeApi>[0][string]> = {}, items: AdminPrompt[] = PROMPTS) {
  return fakeApi({ 'GET /v1/admin/prompts': () => ({ items }), 'GET /v1/admin/config': () => ({ items: [openerItem(), ideasItem()] }), ...extra });
}

const rows = async () => (await screen.findAllByRole('row')).slice(1);

beforeEach(() => {
  resetPanel();
  signInAs(writer);
});

describe('the prompts page', () => {
  it('lists the prompts in their order with the languages they have and their answer kind', async () => {
    renderPanel('/content/prompts', promptsApi());
    expect(await screen.findByRole('heading', { level: 1, name: 'Prompts' })).toBeTruthy();
    const [first, habit, book, voice] = await rows();
    expect(within(first!).getByText('My ideal day off is…')).toBeTruthy();
    expect(within(habit!).getByLabelText('No Türkçe text')).toBeTruthy();
    expect(within(habit!).getByText('Text')).toBeTruthy();
    expect(within(book!).getByRole('switch', { name: 'On: The last book I read' }).getAttribute('aria-checked')).toBe('false');
    // A voice prompt is switched and edited as a text prompt is.
    expect(within(voice!).getByText('Voice')).toBeTruthy();
    expect(within(voice!).getByRole('switch')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Languages' }).className).toContain('hidden sm:table-cell');
    expect(screen.getByRole('columnheader', { name: 'Answer' }).className).toContain('hidden md:table-cell');
  });

  it('starts from an empty list with New prompt for a writer, and none for a reader', async () => {
    renderPanel('/content/prompts', promptsApi({}, []));
    expect(await screen.findByText('No prompts yet.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'New prompt' })).toHaveLength(1);
  });

  it('shows a reader no switch and no New prompt', async () => {
    signInAs(reader);
    renderPanel('/content/prompts', promptsApi());
    const [first] = await rows();
    expect(within(first!).queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New prompt' })).toBeNull();
  });

  it('adds a prompt in three languages; a Persian or an English text is needed first', async () => {
    const api = promptsApi({ 'POST /v1/admin/prompts': (call) => [201, { prompt: prompt(9, { texts: (call.body as { texts: AdminPrompt['texts'] }).texts }), sideEffects: 'done' }] });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'New prompt' }));
    const dialog = await screen.findByRole('dialog', { name: 'New prompt' });
    await user.type(within(dialog).getByLabelText('Türkçe'), 'Bir şarkı');
    await user.click(within(dialog).getByRole('button', { name: 'Add prompt' }));
    expect(within(dialog).getByText('Write a Persian or an English text.')).toBeTruthy();
    expect(api.of('POST /v1/admin/prompts')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('فارسی'), 'یک آهنگ');
    await user.click(within(dialog).getByRole('button', { name: 'Add prompt' }));
    await waitFor(() => expect(api.of('POST /v1/admin/prompts')[0]?.body).toEqual({ texts: { fa: 'یک آهنگ', tr: 'Bir şarkı' }, active: true }));
    expect(await screen.findByText('یک آهنگ')).toBeTruthy();
  });

  it('adds a voice prompt when Voice is chosen, and shows an existing prompt\'s answer kind without a choice', async () => {
    const api = promptsApi({
      'POST /v1/admin/prompts': (call) => [201, { prompt: prompt(9, { kind: 'voice', texts: (call.body as { texts: AdminPrompt['texts'] }).texts }), sideEffects: 'done' }],
    });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'New prompt' }));
    const dialog = await screen.findByRole('dialog', { name: 'New prompt' });
    const kinds = within(dialog).getByRole('radiogroup', { name: 'Answered with' });
    expect(within(kinds).getByRole('radio', { name: 'Text' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(kinds).getByRole('radio', { name: 'Voice' }));
    expect(within(dialog).getByText(/A voice recording, up to 30 seconds/)).toBeTruthy();
    await user.type(within(dialog).getByLabelText('English'), 'My laugh');
    await user.click(within(dialog).getByRole('button', { name: 'Add prompt' }));
    await waitFor(() => expect(api.of('POST /v1/admin/prompts')[0]?.body).toEqual({ texts: { en: 'My laugh' }, active: true, kind: 'voice' }));
    expect(await screen.findByText('My laugh')).toBeTruthy();
  });

  it('edits a prompt on its revision, and reloads it when another admin saved first', async () => {
    let stale = true;
    const api = promptsApi({
      'PATCH /v1/admin/prompts/1': (call) => {
        if (stale) {
          stale = false;
          return problem(409, 'conflict', { reason: 'stale' });
        }
        return { prompt: prompt(1, { rev: 3, texts: (call.body as { texts: AdminPrompt['texts'] }).texts }), sideEffects: 'done' };
      },
    });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    const [first] = await rows();
    await user.click(within(first!).getByRole('button', { name: 'Actions for My ideal day off is…' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit prompt' });
    const english = within(dialog).getByLabelText('English');
    await user.clear(english);
    await user.type(english, 'A perfect day off');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(wholeText('Someone changed this prompt. It was reloaded.'))).toBeTruthy();
    expect(api.of('PATCH /v1/admin/prompts/1')[0]?.body).toEqual({ baseRev: 1, texts: { fa: 'یک روز تعطیل خوب برای من یعنی…', en: 'A perfect day off', tr: 'İdeal izin günüm…' } });
    // The form shows what was read again; saving again sends it on the new revision.
    await user.clear(within(dialog).getByLabelText('English'));
    await user.type(within(dialog).getByLabelText('English'), 'A perfect day off');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.of('PATCH /v1/admin/prompts/1')).toHaveLength(2);
  });

  it('turns a prompt off after a confirm that names the cards checked again', async () => {
    const api = promptsApi({
      'GET /v1/admin/prompts/1/impact': () => ({ listed: { count: 48210, estimate: true, capped: false } }),
      'PATCH /v1/admin/prompts/1': () => ({ prompt: prompt(1, { active: false, rev: 2 }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    const [first] = await rows();
    await user.click(within(first!).getByRole('switch', { name: 'On: My ideal day off is…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Turn this prompt off?' });
    expect(within(confirm).getByText('Its answers leave profiles; people can pick another prompt.')).toBeTruthy();
    expect(await within(confirm).findByText('Cards of about 48,210 people in Discover are checked again.')).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/prompts/1')[0]?.body).toEqual({ baseRev: 1, active: false }));
  });

  it('opens an edit with the cursor after the Persian text, nothing selected, and Save off until something differs', async () => {
    const user = userEvent.setup();
    renderPanel('/content/prompts', promptsApi());
    const [first] = await rows();
    await user.click(within(first!).getByRole('button', { name: 'Actions for My ideal day off is…' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit prompt' });
    const persian = within(dialog).getByLabelText<HTMLTextAreaElement>('فارسی');
    const length = 'یک روز تعطیل خوب برای من یعنی…'.length;
    await waitFor(() => expect(document.activeElement).toBe(persian));
    expect([persian.selectionStart, persian.selectionEnd]).toEqual([length, length]);
    const save = within(dialog).getByRole('button', { name: 'Save changes' });
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.keyboard(' ');
    expect(persian.value).toBe('یک روز تعطیل خوب برای من یعنی… ');
    // A trailing space is not sent (the texts are trimmed): still nothing to save.
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.keyboard('!');
    expect(save.hasAttribute('disabled')).toBe(false);
    await user.keyboard('{Backspace}{Backspace}');
    expect(save.hasAttribute('disabled')).toBe(true);
    const on = within(dialog).getByRole('switch', { name: 'On' });
    await user.click(on);
    expect(save.hasAttribute('disabled')).toBe(false);
    await user.click(on);
    expect(save.hasAttribute('disabled')).toBe(true);
  });

  it('opens a new prompt on its Persian text with Add prompt on, as before', async () => {
    const user = userEvent.setup();
    renderPanel('/content/prompts', promptsApi());
    await rows();
    await user.click(screen.getByRole('button', { name: 'New prompt' }));
    const dialog = await screen.findByRole('dialog', { name: 'New prompt' });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText('فارسی')));
    expect(within(dialog).getByRole('button', { name: 'Add prompt' }).hasAttribute('disabled')).toBe(false);
  });

  it('turns a prompt off from its dialog through the same confirm, and sends the exact body', async () => {
    const api = promptsApi({
      'GET /v1/admin/prompts/1/impact': () => ({ listed: { count: 1200, estimate: false, capped: false } }),
      'PATCH /v1/admin/prompts/1': () => ({ prompt: prompt(1, { active: false, rev: 2 }), sideEffects: 'done' }),
    });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    const [first] = await rows();
    await user.click(within(first!).getByRole('button', { name: 'Actions for My ideal day off is…' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit prompt' });
    await user.click(within(dialog).getByRole('switch', { name: 'On' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Turn this prompt off?' });
    expect(await within(confirm).findByText('Cards of 1,200 people in Discover are checked again.')).toBeTruthy();
    expect(api.of('PATCH /v1/admin/prompts/1')).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(api.of('PATCH /v1/admin/prompts/1')[0]?.body).toEqual({ baseRev: 1, active: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('heads the switch column Status, and shows a Turkish panel the English text of a prompt without Turkish', async () => {
    renderPanel('/content/prompts', promptsApi(), { locale: 'tr' });
    const [, habit] = await rows();
    expect(screen.getByRole('columnheader', { name: 'Durum' })).toBeTruthy();
    expect(within(habit!).getByText('A small habit I love')).toBeTruthy();
    expect(within(habit!).queryByText('یک عادت کوچک که دوستش دارم')).toBeNull();
  });

  it('puts the prompts in a new order', async () => {
    const api = promptsApi({ 'PUT /v1/admin/prompts/order': () => ({ items: [PROMPTS[1]!, PROMPTS[0]!, PROMPTS[2]!, PROMPTS[3]!], sideEffects: 'done' }) });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change order' });
    await user.click(within(dialog).getByRole('button', { name: 'Move A small habit I love up' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save order' }));
    await waitFor(() => expect(api.of('PUT /v1/admin/prompts/order')[0]?.body).toEqual({ ids: [2, 1, 3, 4] }));
  });

  it('closes the order dialog and reads the list again when it changed meanwhile', async () => {
    const api = promptsApi({ 'PUT /v1/admin/prompts/order': () => problem(409, 'conflict', { reason: 'stale' }) });
    const user = userEvent.setup();
    renderPanel('/content/prompts', api);
    await rows();
    await user.click(screen.getByRole('button', { name: 'Change order' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change order' });
    await user.click(within(dialog).getByRole('button', { name: 'Move A small habit I love up' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save order' }));
    expect(await screen.findByText(wholeText('The list changed. It was reloaded.'))).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(api.of('GET /v1/admin/prompts').length).toBeGreaterThan(1));
  });
});

describe('the opening question', () => {
  const card = async () => (await screen.findByRole('heading', { name: 'Opening question' })).closest('form')!;
  /** The questions' rows, in order. */
  const questions = (section: HTMLElement) => within(section).getAllByRole('listitem');

  function savingApi(saved: Call[]) {
    return promptsApi({
      'PUT /v1/admin/config/profile.opener': (call) => {
        saved.push(call);
        return { item: openerItem((call.body as { value: { enabled: boolean } }).value.enabled, v('opener-2')) };
      },
      'PUT /v1/admin/config/profile.opener_ideas': (call) => {
        saved.push(call);
        return { item: ideasItem((call.body as { value: LocalizedTexts[] }).value, v('ideas-2')) };
      },
    });
  }

  it('is read with the content keys alone, and shows the questions the app offers until some are saved', async () => {
    const api = savingApi([]);
    renderPanel('/content/prompts', api);
    const section = await card();
    expect(api.of('GET /v1/admin/config')[0]?.query['keys']).toBe('profile.opener,profile.opener_ideas');
    expect(within(section).getByRole('switch', { name: 'Opening question on' }).getAttribute('aria-checked')).toBe('true');
    const rows = questions(section);
    expect(rows).toHaveLength(OPENER_IDEAS_DEFAULT.length);
    expect(within(rows[0]!).getByRole('textbox', { name: 'Question 1, فارسی' })).toHaveProperty('value', OPENER_IDEAS_DEFAULT[0]!.fa);
    expect(within(rows[0]!).getByRole('textbox', { name: 'Question 1, فارسی' }).getAttribute('dir')).toBe('rtl');
    // Six is the most: no seventh.
    expect(within(section).queryByRole('button', { name: 'Add a question' })).toBeNull();
  });

  it('turns off alone: the questions are not sent with it', async () => {
    const saved: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/prompts', savingApi(saved));
    const section = await card();
    await user.click(within(section).getByRole('switch', { name: 'Opening question on' }));
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ path: '/v1/admin/config/profile.opener', body: { value: { enabled: false }, baseVersion: v('opener') } });
  });

  it('saves the questions as they are now, trimmed, without the empty languages', async () => {
    const saved: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/prompts', savingApi(saved));
    const section = await card();
    for (const n of [6, 5, 4]) await user.click(within(section).getByRole('button', { name: `Remove question ${String(n)}` }));
    expect(questions(section)).toHaveLength(3);
    // Three is the fewest: none of them can go.
    expect(within(section).getByRole('button', { name: 'Remove question 1' })).toHaveProperty('disabled', true);
    await user.click(within(section).getByRole('button', { name: 'Add a question' }));
    await user.type(within(section).getByRole('textbox', { name: 'Question 4, فارسی' }), ' دریا یا کوه؟ ');
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ path: '/v1/admin/config/profile.opener_ideas', body: { value: [...OPENER_IDEAS_DEFAULT.slice(0, 3), { fa: 'دریا یا کوه؟' }], baseVersion: v('ideas') } });
  });

  it('refuses a question without a Persian or an English text at its row, without a request', async () => {
    const saved: Call[] = [];
    const user = userEvent.setup();
    renderPanel('/content/prompts', savingApi(saved));
    const section = await card();
    await user.clear(within(section).getByRole('textbox', { name: 'Question 2, فارسی' }));
    await user.clear(within(section).getByRole('textbox', { name: 'Question 2, English' }));
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    const second = questions(section)[1]!;
    expect(await within(second).findByText('Write a Persian or an English text.')).toBeTruthy();
    expect(within(second).getByRole('textbox', { name: 'Question 2, فارسی' }).getAttribute('aria-invalid')).toBe('true');
    expect(within(second).getByRole('textbox', { name: 'Question 2, Türkçe' }).getAttribute('aria-invalid')).toBe('false');
    expect(saved).toHaveLength(0);
  });

  it('puts a refusal of the server at the question it names', async () => {
    const user = userEvent.setup();
    renderPanel(
      '/content/prompts',
      promptsApi({
        'PUT /v1/admin/config/profile.opener_ideas': () => problem(422, 'field_invalid', { errors: [{ in: 'body', pointer: '/value/2/en', code: 'invalid', message: 'x' }] }),
      }),
    );
    const section = await card();
    await user.type(within(section).getByRole('textbox', { name: 'Question 3, English' }), '!');
    await user.click(within(section).getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(within(section).getByText('Fix the marked fields and try again.')).toBeTruthy());
    expect(questions(section).map((row) => row.querySelector('p') !== null)).toEqual([false, false, true, false, false, false]);
  });

  it('shows a reader the questions without a way to change them', async () => {
    signInAs(reader);
    renderPanel('/content/prompts', savingApi([]));
    const section = await card();
    expect(questions(section)).toHaveLength(6);
    expect(within(section).queryByRole('button')).toBeNull();
    expect(within(section).getByRole('switch').matches(':disabled')).toBe(true);
  });
});
