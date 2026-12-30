import { controlProblem, linkAddress, linkName, type ControlId, type ControlProblem, type LinksControl, type LinksValue } from '@app/shared';
import { ExternalLink } from 'lucide-react';
import { useId, useState } from 'react';
import { pageGlyphs } from '@/components/preview/glyphs';
import { Glyph } from '@/components/preview/pieces';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { partName } from './words';

/** How what is typed for a page begins: a name on a network, a whole address for the app's own website. */
const beginning = (control: LinksControl, page: string) => (control.pages[page]?.length === 0 ? 'https://' : '@');

/**
 * The app's pages elsewhere, one field each, with the icon it has in the
 * app: its name alone is enough, and shown. Beside it the page itself can be
 * opened, to see that it is the right one. An empty one is not drawn in the
 * app.
 */
export function LinksPart({
  id,
  control,
  value,
  problem,
  onChange,
}: {
  id: ControlId;
  control: LinksControl;
  value: LinksValue | null;
  problem: ControlProblem | null;
  onChange: (value: LinksValue | null) => void;
}) {
  const { t } = useI18n();
  const baseId = useId();
  /** The field being typed in, as it is typed. */
  const [typing, setTyping] = useState<{ page: string; text: string } | null>(null);
  const pages = Object.keys(control.pages);
  const wrong = problem?.code === 'link' ? problem.page : null;

  const withText = (page: string, text: string): LinksValue | null => {
    const next = Object.fromEntries(
      pages.flatMap((it) => {
        const address = it === page ? linkAddress(control, page, text) : value?.[it];
        return address === undefined || address === '' ? [] : [[it, address]];
      }),
    );
    return Object.keys(next).length === 0 ? null : next;
  };

  function type(page: string, text: string) {
    setTyping({ page, text });
    // Half an address is no mistake yet: it is taken as soon as it leads somewhere, or when the field is left.
    const next = withText(page, text);
    if (next === null || controlProblem(id, next) === null) onChange(next);
  }

  function leave() {
    if (typing !== null) onChange(withText(typing.page, typing.text));
    setTyping(null);
  }

  return (
    <div className="grid w-full gap-2 md:grid-cols-2">
      {pages.map((page) => {
        const address = value?.[page];
        const given = address !== undefined && wrong !== page ? address : null;
        return (
          <div key={page} className="flex items-center gap-2.5 rounded-lg bg-secondary/70 py-1.5 ps-3 pe-1.5">
            <Glyph name={pageGlyphs[page as keyof typeof pageGlyphs]} size={20} className="text-secondary-foreground" />
            <label htmlFor={`${baseId}-${page}`} className="w-17 shrink-0 text-sm font-medium">
              {partName(t, id, page)}
            </label>
            <Input
              id={`${baseId}-${page}`}
              dir="ltr"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={beginning(control, page)}
              aria-invalid={wrong === page && typing?.page !== page ? true : undefined}
              value={typing?.page === page ? typing.text : address === undefined ? '' : linkName(control, page, address)}
              onChange={(event) => type(page, event.target.value)}
              onBlur={leave}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              className="min-w-0 flex-1"
            />
            <span className="-ms-1.5 size-9 shrink-0 max-sm:size-11">
              {given !== null && (
                <a
                  href={given}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('controls.links.open', { name: partName(t, id, page) })}
                  title={t('controls.links.open', { name: partName(t, id, page) })}
                  className="grid size-full place-items-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ExternalLink aria-hidden="true" className="size-4" />
                </a>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
