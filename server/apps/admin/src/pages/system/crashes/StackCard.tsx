import { crashLineKind, type AdminCrashDetail, type AdminCrashSample } from '@app/shared';
import { Copy, FileSearch, FileText, ListFilter, Terminal, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { inDigitsOf } from '@/lib/appConfigForm';
import { buildText, crashCopy } from '@/lib/crashes';
import { formatDateTime } from '@/lib/format';
import { MappingError, readMappingFile, retrace, type Mapping, type MappingProblem } from '@/lib/retrace';
import { formatPercent, formatSpan } from '@/lib/stats';
import { formatBytes } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { Fact } from '../jobs/parts';

/** What reads a stack outside the panel (the Android SDK's command-line tools). */
const COMMAND = 'retrace mapping.txt stack.txt';

const PROBLEM: Readonly<Record<MappingProblem, MessageKey>> = {
  not_mapping: 'crashes.mapping.error.notMapping',
  other_build: 'crashes.mapping.error.otherBuild',
  no_names: 'crashes.mapping.error.noNames',
};

/** The two ways a stack is shown once its build's mapping is read. */
const VIEW = { readable: 'crashes.mapping.view.readable', kept: 'crashes.mapping.view.kept' } as const satisfies Record<string, MessageKey>;

const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => showToast((t) => t('common.copied')));

/** A build's mapping as this page holds it: the classes its stacks name, and nothing longer than the page is open. */
interface ReadMapping {
  build: number;
  mapping: Mapping;
}

/**
 * The newest stacks of a fault, one at a time: the phone and the moment it
 * comes from, and the stack left to right in mono with a copy button. A
 * build's `mapping.txt` chosen here turns the shrunk names back into the
 * source's, in this browser: the file is sent nowhere.
 */
export function StackCard({ fault }: { fault: AdminCrashDetail }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const [read, setRead] = useState<ReadMapping | null>(null);
  const [view, setView] = useState<'readable' | 'kept'>('readable');
  const sample = fault.samples.find((one) => one.id === picked) ?? fault.samples[0];
  if (sample === undefined) {
    return (
      <Card className="gap-0 overflow-hidden py-0">
        <CardHead icon={FileText} title={t('crashes.stack.title')} />
        <EmptyState compact icon={FileText} title={t('crashes.stack.gone')} />
      </Card>
    );
  }
  const mapping = read?.build === sample.build ? read.mapping : null;
  const shown = mapping && view === 'readable' ? retrace(sample.stack, mapping) : sample.stack;
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHead
        icon={FileText}
        title={t('crashes.stack.title')}
        actions={
          <>
            {fault.samples.length > 1 && (
              <span className="relative block w-full min-w-0 sm:w-80">
                <ListFilter className="pointer-events-none absolute start-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <NativeSelect id={`${id}-sample`} aria-label={t('crashes.stack.pick')} className="ps-8 pe-8" value={sample.id} onChange={(event) => setPicked(event.target.value)}>
                  {fault.samples.map((one) => (
                    <option key={one.id} value={one.id}>
                      {t('crashes.stack.option', { build: buildText(one.build, one.buildName, locale), time: formatDateTime(one.happenedAt, locale) })}
                    </option>
                  ))}
                </NativeSelect>
              </span>
            )}
            {sample.stack !== '' && (
              <Button variant="outline" size="sm" onClick={() => copy(crashCopy(fault, sample, shown))}>
                <Copy aria-hidden="true" />
                {t('crashes.stack.copy')}
              </Button>
            )}
          </>
        }
      />
      <SampleFacts sample={sample} />
      {sample.stack === '' ? (
        <EmptyState compact icon={FileText} title={t('crashes.stack.none')} body={t('crashes.stack.noneBody')} />
      ) : (
        <>
          <Stack text={shown} label={t('crashes.stack.title')} />
          <MappingReader fault={fault} sample={sample} mapping={mapping} view={view} onView={setView} onRead={setRead} />
        </>
      )}
    </Card>
  );
}

function SampleFacts({ sample }: { sample: AdminCrashSample }) {
  const { t, locale } = useI18n();
  const unknown = <span className="text-muted-foreground">{t('common.none')}</span>;
  const code = (value: string | null) => (value === null ? unknown : <bdi dir="ltr">{value}</bdi>);
  return (
    <dl className="grid grid-cols-2 gap-x-5 gap-y-3 border-b px-5 py-4 sm:grid-cols-3 lg:grid-cols-[repeat(6,auto)]">
      <Fact label={t('crashes.sample.at')}>{formatDateTime(sample.happenedAt, locale)}</Fact>
      <Fact label={t('crashes.sample.phone')}>{code(sample.phone)}</Fact>
      <Fact label={t('devices.android')}>{sample.android === null ? unknown : inDigitsOf(sample.android, locale)}</Fact>
      <Fact label={t('crashes.sample.screen')}>{code(sample.screen)}</Fact>
      <Fact label={t('crashes.sample.open')}>{sample.openSeconds === null ? unknown : formatSpan(sample.openSeconds, locale)}</Fact>
      <Fact label={t('crashes.sample.memory')}>
        {sample.freeMemoryMb === null && !sample.lowMemory ? (
          unknown
        ) : (
          <span className="flex flex-wrap items-center gap-1.5">
            {sample.freeMemoryMb !== null && formatBytes(sample.freeMemoryMb * 1024 * 1024, locale)}
            {sample.lowMemory && <Badge variant="warning">{t('crashes.sample.low')}</Badge>}
          </span>
        )}
      </Fact>
    </dl>
  );
}

const INK = { error: 'font-semibold text-destructive', own: 'text-foreground', platform: 'text-muted-foreground' } as const;

/** A stack as it is read: the errors in red, the app's own frames in ink, the phone's and the language's muted. */
function Stack({ text, label }: { text: string; label: string }) {
  return (
    // A box that scrolls on its own takes the keyboard's focus, so it can be read without a pointer.
    <pre dir="ltr" tabIndex={0} role="region" aria-label={label} className="max-h-[32rem] overflow-auto bg-muted/40 px-5 py-4 text-start font-mono text-xs leading-relaxed [tab-size:2]">
      {text.split('\n').map((line, i) => (
        <span key={i} className={INK[crashLineKind(line.replace('<OR> ', ''))]}>
          {line}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

function MappingReader({
  fault,
  sample,
  mapping,
  view,
  onView,
  onRead,
}: {
  fault: AdminCrashDetail;
  sample: AdminCrashSample;
  mapping: Mapping | null;
  view: 'readable' | 'kept';
  onView: (view: 'readable' | 'kept') => void;
  onRead: (read: ReadMapping | null) => void;
}) {
  const { t, locale } = useI18n();
  const file = useRef<HTMLInputElement>(null);
  /** How far the file is read (0 to 1); null: nothing is being read. */
  const [share, setShare] = useState<number | null>(null);
  const [problem, setProblem] = useState<Wording | null>(null);
  const build = buildText(sample.build, sample.buildName, locale);

  async function choose(chosen: File) {
    setProblem(null);
    setShare(0);
    let last = 0;
    try {
      const stacks = fault.samples.filter((one) => one.build === sample.build).map((one) => one.stack);
      const read = await readMappingFile(chosen, stacks, (next) => {
        // A redraw at every percent, not at every piece.
        if (next - last >= 0.01 || next === 1) {
          last = next;
          setShare(next);
        }
      });
      onView('readable');
      onRead({ build: sample.build, mapping: read });
    } catch (error) {
      const why = error instanceof MappingError ? error.problem : 'not_mapping';
      const words: Wording = (say) => say(PROBLEM[why], { build });
      setProblem(() => words);
    } finally {
      setShare(null);
    }
  }

  return (
    <CardBody className="grid gap-3 border-t">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-72 text-sm leading-relaxed text-muted-foreground">{mapping ? t('crashes.mapping.read', { build }) : t('crashes.mapping.about', { build })}</p>
        {mapping ? (
          <span className="flex flex-wrap items-center gap-2">
            <Segmented label={t('crashes.mapping.view')} value={view} options={['readable', 'kept'] as const} text={(option) => t(VIEW[option])} onChange={onView} />
            <Button variant="ghost" size="sm" onClick={() => onRead(null)}>
              <X aria-hidden="true" />
              {t('crashes.mapping.close')}
            </Button>
          </span>
        ) : (
          <>
            <input
              ref={file}
              type="file"
              accept=".txt,.map,.gz,text/plain,application/gzip"
              className="sr-only"
              tabIndex={-1}
              aria-label={t('crashes.mapping.choose')}
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                // The same file can be chosen again after a problem.
                event.target.value = '';
                if (chosen) void choose(chosen);
              }}
            />
            <Button variant="outline" size="sm" disabled={share !== null} onClick={() => file.current?.click()}>
              <FileSearch aria-hidden="true" />
              {share === null ? t('crashes.mapping.choose') : t('crashes.mapping.reading', { percent: formatPercent(share, locale, 0) })}
            </Button>
          </>
        )}
      </div>
      {problem && !mapping && (
        <p role="alert" className="text-sm text-destructive">
          <Worded text={problem} />
        </p>
      )}
      {!mapping && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs leading-relaxed text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Terminal className="size-3.5 shrink-0" aria-hidden="true" />
            {t('crashes.mapping.command')}
          </span>
          <button
            type="button"
            dir="ltr"
            onClick={() => copy(COMMAND)}
            aria-label={t('crashes.mapping.copyCommand')}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 font-mono text-foreground transition-colors hover:bg-accent"
          >
            {COMMAND}
            <Copy className="size-3" aria-hidden="true" />
          </button>
        </div>
      )}
    </CardBody>
  );
}
