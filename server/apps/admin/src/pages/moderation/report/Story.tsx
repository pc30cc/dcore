import type { AdminReportDetail, AdminReportFiling, AdminUserRef } from '@app/shared';
import { ArrowRight, Bot, ChevronRight, ImageOff, Maximize2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { CloseLook } from '@/components/moderation/CloseLook';
import { PenaltyList } from '@/components/moderation/Penalty';
import { PersonLine } from '@/components/moderation/PersonLine';
import { ReviewPhoto } from '@/components/moderation/ReviewPhoto';
import { Badge } from '@/components/ui/badge';
import { IconChip } from '@/components/ui/icon-chip';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatAgo, formatDateTime, formatNumber, joinFacts, localized } from '@/lib/format';
import { openReport } from '@/lib/moderation';
import { countedBy, reportSentence, whomOf, wordsOf } from '@/lib/reports';
import { useNow } from '@/lib/support';
import { cn } from '@/lib/utils';
import { Part, Small } from './Part';

/** What stands beside a name when the account is not simply there. */
function Standing({ user }: { user: AdminUserRef }) {
  const { t } = useI18n();
  if (user.status === 'active') return null;
  const out = user.status === 'suspended' || user.status === 'banned';
  return <Badge variant={out ? 'destructive' : 'muted'}>{t(`status.account.${user.status}` as MessageKey)}</Badge>;
}

/** Who complains about whom, and in what words; or what the app noticed by itself. */
export function WhoSaysWhat({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const words = wordsOf(report);
  const counted = countedBy(t, report);
  return (
    <section aria-label={t('report.told')} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border bg-card px-4 py-4 text-card-foreground shadow-card sm:px-5 sm:py-5">
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-x-4 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        {report.reporter ? (
          <PersonLine user={report.reporter} facts={[t('report.role.reporter')]} mark={<Standing user={report.reporter} />} />
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <IconChip icon={Bot} size="lg" />
            <div className="grid min-w-0 gap-0.5">
              <p className="text-[0.9375rem] leading-6 font-semibold">{t('report.role.app')}</p>
              <p className="text-[0.8125rem] leading-5 text-muted-foreground">{t('report.role.app.hint')}</p>
            </div>
          </div>
        )}
        <ArrowRight className="size-5 text-muted-foreground max-sm:hidden rtl:-scale-x-100" strokeWidth={1.75} aria-hidden="true" />
        <PersonLine user={report.reported} facts={[t('report.role.reported')]} mark={<Standing user={report.reported} />} />
      </div>
      {report.reporter ? (
        words.length > 0 ? (
          words.map(({ text, at }) => (
            <figure key={text} className="grid gap-1.5">
              <blockquote dir="auto" className="rounded-2xl rounded-ss-md bg-primary-soft px-4 py-3.5 text-[1.0625rem] leading-8 break-words whitespace-pre-wrap">
                {text}
              </blockquote>
              <figcaption className="text-[0.8125rem] leading-5 text-muted-foreground">{formatDateTime(at, locale)}</figcaption>
            </figure>
          ))
        ) : (
          <p className="text-sm leading-7 text-muted-foreground">
            {t('report.noWords')} <span className="whitespace-nowrap">{formatDateTime(report.filedAt, locale)}</span>
          </p>
        )
      ) : (
        <p dir="auto" className="text-[1.0625rem] leading-8 whitespace-pre-wrap">
          {counted ?? report.details}
        </p>
      )}
    </section>
  );
}

/** What was kept of the reported person when somebody complained: the photo it is about, and their profile as it was. */
export function Proof({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const veiled = report.reason === 'child_safety';
  const photos = report.filings.flatMap((filing) => (filing.photo ? [{ id: filing.id, photo: filing.photo }] : []));
  const profiles = report.filings.flatMap((filing) => (filing.profile ? [{ id: filing.id, at: filing.at, profile: filing.profile }] : []));
  // Of a chat the profile is a side matter: it is there, folded.
  const aside = report.context === 'chat' || report.context === 'call';
  return (
    <>
      {photos.length > 0 && (
        <Part title={t('report.photo')}>
          <ul className="flex flex-wrap gap-4">
            {photos.map(({ id, photo }) => (
              <li key={id} className="grid w-full max-w-64 justify-items-start gap-2">
                <Shot url={photo.url} label={t('report.photo')} veiled={veiled} large />
                {photo.status && <Badge variant={photo.status === 'rejected' ? 'destructive' : photo.status === 'approved' ? 'success' : 'muted'}>{t(`photoStatus.${photo.status}` as MessageKey)}</Badge>}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {profiles.map(({ id, at, profile }) =>
        aside ? (
          <details key={id} className="group rounded-2xl border bg-card text-card-foreground shadow-card">
            <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-2xl px-4 text-[0.9375rem] font-semibold select-none sm:px-5 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0 flex-1">{t('report.profileThen')}</span>
              <ChevronRight className="size-4 text-muted-foreground transition-transform duration-160 ease-standard group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:-rotate-90" aria-hidden="true" />
            </summary>
            <div className="px-4 pb-5 sm:px-5">
              <ProfileThen profile={profile} veiled={veiled} />
            </div>
          </details>
        ) : (
          <Part key={id} title={t('report.profileThen')} end={profiles.length > 1 ? <span className="text-[0.8125rem] text-muted-foreground">{formatDateTime(at, locale)}</span> : undefined}>
            <ProfileThen profile={profile} veiled={veiled} />
          </Part>
        ),
      )}
    </>
  );
}

/** A profile as it was: the photos, then the words, each under the question it answers. */
function ProfileThen({ profile, veiled }: { profile: NonNullable<AdminReportFiling['profile']>; veiled: boolean }) {
  const { t, locale } = useI18n();
  const texts = [
    ...(profile.about ? [{ key: 'about', label: t('user.field.about'), text: profile.about }] : []),
    ...profile.prompts.map((prompt, i) => ({ key: `${prompt.promptId}-${i}`, label: localized(prompt.question, locale, t('texts.part.prompt', { n: i + 1 })), text: prompt.answer ?? t('user.voiceAnswer') })),
    ...(profile.opener ? [{ key: 'opener', label: t('texts.part.opener'), text: profile.opener.text }] : []),
  ];
  const facts = [profile.name, profile.job].filter((fact): fact is string => Boolean(fact));
  return (
    <div className="grid gap-4">
      {profile.photos.length > 0 && (
        <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6">
          {profile.photos.map((photo, i) => (
            <li key={photo.id}>
              <Shot url={photo.thumbUrl} label={t('faces.photo.other', { n: formatNumber(i + 1, locale) })} veiled={veiled} />
            </li>
          ))}
        </ul>
      )}
      {facts.length > 0 && <p className="text-[0.9375rem] leading-7 font-semibold">{joinFacts(facts, locale)}</p>}
      {texts.length > 0 && (
        <dl className="grid gap-x-8 gap-y-3.5 sm:grid-cols-2">
          {texts.map(({ key, label, text }) => (
            <div key={key} className="grid min-w-0 content-start gap-0.5">
              <dt dir="auto" className="text-[0.8125rem] leading-6 text-muted-foreground">
                {label}
              </dt>
              <dd dir="auto" className="text-[0.9375rem] leading-7 break-words whitespace-pre-wrap">
                {text}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** A photo that was kept, a tap from as large as the screen; veiled first where a child may be on it. */
function Shot({ url, label, veiled, large = false }: { url: string | undefined; label: string; veiled: boolean; large?: boolean }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const covered = veiled && !shown;
  if (!large) {
    return (
      <span className="relative block aspect-[4/5] overflow-hidden rounded-lg bg-stage">
        {url ? (
          <button type="button" onClick={() => (covered ? setShown(true) : setOpen(true))} aria-label={covered ? t('photos.show') : t('photos.large', { which: label })} className="block size-full rounded-lg">
            <img src={url} alt="" loading="lazy" className={cn('size-full object-cover', covered && 'scale-110 blur-xl')} />
          </button>
        ) : (
          <span className="grid size-full place-items-center text-muted-foreground" title={t('report.photoGone')}>
            <ImageOff className="size-4" aria-hidden="true" />
            <span className="sr-only">{t('report.photoGone')}</span>
          </span>
        )}
        {open && url && <CloseLook url={url} title={label} onClose={() => setOpen(false)} />}
      </span>
    );
  }
  return (
    <>
      <ReviewPhoto url={url} alt={label} veiled={covered} onReveal={() => setShown(true)} className="aspect-[4/5] w-full rounded-xl">
        {url && !covered && (
          <button type="button" onClick={() => setOpen(true)} aria-label={t('photos.large', { which: label })} className="absolute inset-0 rounded-xl">
            <Maximize2 className="absolute end-2.5 top-2.5 size-7 rounded-full bg-black/35 p-1.5 text-white" aria-hidden="true" />
          </button>
        )}
      </ReviewPhoto>
      {open && url && <CloseLook url={url} title={label} onClose={() => setOpen(false)} />}
    </>
  );
}

/** What is known from before: what was decided about them, and who else complains. */
export function Before({ report, state }: { report: AdminReportDetail; state: unknown }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const { record, otherOpen } = report;
  if (record === undefined && otherOpen.length === 0) return null;
  // What was decided on this complaint itself stands beside it, not in here.
  const none = openReport(report) ? 'report.before.none' : 'report.before.noneElse';
  return (
    <Part title={t('report.before')}>
      {record && (record.length > 0 ? <PenaltyList actions={record} /> : <p className="text-sm leading-7 text-secondary-foreground">{t(none, { whom: whomOf(t, report) })}</p>)}
      {otherOpen.length > 0 && (
        <div className="grid gap-1">
          <Small>{t('report.others')}</Small>
          <ul className="grid divide-y overflow-hidden rounded-xl border">
            {otherOpen.map((other) => (
              <li key={other.id}>
                <Link to={`/moderation/reports/${other.id}`} state={state} className="flex min-h-14 items-center gap-3 px-3.5 py-2.5 transition-colors duration-160 ease-standard hover:bg-accent">
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="text-sm leading-6 font-medium text-pretty">
                      <Worded text={(t) => reportSentence(t, other)} />
                    </span>
                    <span className="text-[0.8125rem] leading-5 text-muted-foreground">{formatAgo(other.filedAt, locale, now)}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Part>
  );
}
