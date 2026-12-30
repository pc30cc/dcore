import type { AdminUserDetail, TextState } from '@app/shared';
import { Check, FileText, IdCard, Images, PencilLine, ShieldAlert, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { TextDecisionDialog, type TextDecision } from '@/components/moderation/TextDecisionDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PromptAnswer } from '@/components/moderation/VoiceAnswer';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { ageOn, basicsEditable, type BasicsPart } from '@/lib/basics';
import { formatDate, formatNumber, joinFacts, languageName, listOf, localized, regionName } from '@/lib/format';
import { campaignText, installSourceKeys } from '@/lib/installSource';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys, storeUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { actionTone, reasonLabel, savedToast, standingPeriod } from '@/lib/users';
import { BasicsDialog } from '../BasicsDialog';
import { ExportCard } from '../ExportCard';
import { LinksCard } from '../LinksCard';
import { PhoneReveal } from '../PhoneReveal';
import { ReferralCard } from '../ReferralCard';
import { SectionCard } from '../SectionCard';
import { SocialCard } from '../SocialCard';
import { PhotosTab } from './PhotosTab';
import { VideoCard } from './VideoCard';

const stateVariant: Readonly<Record<TextState, 'success' | 'warning' | 'destructive'>> = { checking: 'warning', approved: 'success', rejected: 'destructive' };

function StateBadge({ state }: { state: TextState }) {
  const { t } = useI18n();
  return (
    <Badge variant={stateVariant[state]} dot>
      {t(`textState.${state}` as MessageKey)}
    </Badge>
  );
}

/** The profile tab: the texts with their states and decisions, the photos, the profile video, and the account's details. */
export function ProfileTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [correcting, setCorrecting] = useState<BasicsPart | null>(null);
  const profile = user.profile;
  const canCorrect = can(me, 'users.basics') && basicsEditable(user);
  // The parts a decision can be made on: about and job, the prompt answers (written or recorded) and the opening question.
  const opener = profile?.opener;
  const hasText = profile !== null && (profile.about !== null || profile.job !== null || profile.prompts.length > 0 || opener !== undefined);
  const canDecide = can(me, 'moderation.decide') && hasText && user.status !== 'deleted';
  const waiting = profile !== null && (profile.textState === 'checking' || profile.prompts.some((p) => p.status === 'checking') || opener?.status === 'checking');
  const promptLabel = (prompt: { position: number; question: Partial<Record<string, string>> }) => localized(prompt.question, locale, t('texts.part.prompt', { n: prompt.position + 1 }));

  function decided(result: TextDecision, done: MessageKey) {
    for (const key of [queryKeys.user(user.id), ['user', user.id, 'moderation'], ['user', user.id, 'audit']]) void queryClient.invalidateQueries({ queryKey: key });
    savedToast(result.sideEffects, done);
  }

  async function approve() {
    if (!profile || busy) return;
    setBusy(true);
    try {
      decided(await apiRequest<TextDecision>(`/v1/admin/moderation/texts/${user.id}/approve`, { method: 'POST', body: { version: profile.version } }), 'texts.approved');
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('texts.stale'), 'error', 6_000);
        void queryClient.invalidateQueries({
          queryKey: queryKeys.user(user.id),
        });
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  // On a narrow screen the side column dissolves into the page's column, and what stands comes first.
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid min-w-0 content-start gap-6">
        <SectionCard
          icon={FileText}
          title={t('user.section.texts')}
          actions={
            canDecide && (
              <>
                <Button size="sm" variant="outline" onClick={() => void approve()} disabled={busy || !waiting}>
                  <Check aria-hidden="true" />
                  {t('texts.approve')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setRejecting(true)} disabled={busy}>
                  <X aria-hidden="true" />
                  {t('texts.reject')}
                </Button>
              </>
            )
          }
        >
          {profile === null ? (
            <EmptyState compact icon={FileText} title={t('user.noProfile')} />
          ) : !hasText ? (
            <EmptyState compact icon={FileText} title={t('user.noTexts')} />
          ) : (
            <dl className="grid gap-5">
              <TextPart label={t('user.field.about')} state={profile.textState} reason={profile.textRejectReason}>
                {profile.about}
              </TextPart>
              <TextPart label={t('user.field.job')} state={profile.textState} reason={profile.textRejectReason}>
                {profile.job}
              </TextPart>
              {profile.prompts.map((prompt) => (
                <TextPart key={prompt.position} label={promptLabel(prompt)} state={prompt.status} reason={prompt.rejectReason}>
                  <PromptAnswer prompt={prompt} label={promptLabel(prompt)} />
                </TextPart>
              ))}
              {opener && (
                <TextPart label={t('texts.part.opener')} state={opener.status} reason={opener.rejectReason}>
                  {opener.text}
                </TextPart>
              )}
            </dl>
          )}
        </SectionCard>
        <SectionCard icon={Images} title={t('user.section.photos')}>
          <PhotosTab user={user} />
        </SectionCard>
        <VideoCard user={user} />
      </div>
      <div className="contents lg:grid lg:content-start lg:gap-6">
        {user.standing.length > 0 && (
          <div className="order-first lg:order-none">
            <SectionCard icon={ShieldAlert} tone="red" title={t('user.section.standing')} flush>
              <ul className="divide-y text-sm">
                {user.standing.map((action) => (
                  <li key={action.id} className="grid gap-1.5 px-5 py-3.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <Badge variant={actionTone[action.kind] ?? 'secondary'} dot>
                        {t(`kind.action.${action.kind}` as MessageKey)}
                      </Badge>
                      <span className="font-medium">{t(reasonLabel(action))}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{standingPeriod(action, t, locale)}</span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          </div>
        )}
        <SectionCard icon={IdCard} title={t('user.section.details')} flush>
          <dl className="grid px-5 py-2 text-sm">
            <Detail label={t('user.field.gender')}>
              {user.gender ? t(`gender.${user.gender}` as MessageKey) : t('common.none')}
              {canCorrect && <CorrectButton label={t('basics.correctGender')} onClick={() => setCorrecting('gender')} />}
            </Detail>
            <Detail label={t('user.field.birthDate')}>
              {/* The age after the date: what the person's card shows. */}
              {user.birthDate ? joinFacts([formatDate(`${user.birthDate}T12:00:00.000Z`, locale), t('user.age', { age: ageOn(user.birthDate, new Date()) })], locale) : t('common.none')}
              {canCorrect && <CorrectButton label={t('basics.correctBirthDate')} onClick={() => setCorrecting('birthDate')} />}
            </Detail>
            {profile?.intention && <Detail label={t('user.field.intention')}>{t(`intention.${profile.intention}` as MessageKey)}</Detail>}
            <Detail label={t('users.col.country')}>{user.country ? regionName(user.country, locale) : t('common.none')}</Detail>
            <Detail label={t('user.field.locale')}>
              {languageName(user.locale, locale)}{' '}
              <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                {user.locale}
              </span>
            </Detail>
            <Detail label={t('users.col.joined')}>{formatDate(user.createdAt, locale)}</Detail>
            <Detail label={t('users.col.lastActive')}>{user.lastActiveOn ? formatDate(`${user.lastActiveOn}T12:00:00.000Z`, locale) : t('common.none')}</Detail>
            {profile && (
              <Detail label={t('user.field.completeness')}>
                {t('user.percent', {
                  value: formatNumber(profile.completeness, locale),
                })}
              </Detail>
            )}
            <Detail label={t('user.field.signIn')}>{listOf([user.phoneOnFile ? t('user.signIn.phone') : '', user.googleOnFile ? t('user.signIn.google') : ''].filter(Boolean), locale) || t('common.none')}</Detail>
            {user.phoneOnFile && can(me, 'users.view_phone') && (
              <Detail label={t('user.signIn.phone')}>
                <PhoneReveal user={user} />
              </Detail>
            )}
            <Detail label={t('user.field.openReports')}>{user.openReports.more ? t('user.openReports.more', { count: 20 }) : formatNumber(user.openReports.count, locale)}</Detail>
            {/* Where the app was installed from, as the first sign-in named it (never changes). */}
            <Detail label={t('user.field.installSource')}>{t(installSourceKeys[user.installSource ?? 'unknown'])}</Detail>
            <Detail label={t('user.field.installCampaign')}>
              {user.installCampaign ? (
                <span dir="ltr" className="font-mono text-xs">
                  {campaignText(user.installCampaign)}
                </span>
              ) : (
                t('common.none')
              )}
            </Detail>
          </dl>
        </SectionCard>
        {/* Instagram and Spotify, as stored (cleared with users.edit). */}
        <LinksCard user={user} />
        {/* Invites: read with the growth pages' permission too (the route asks for both). */}
        {can(me, 'campaigns.read') && can(me, 'users.read') && <ReferralCard user={user} />}
        {/* Social mode: its line is a text of the person's (cleared with users.edit). */}
        {can(me, 'users.read') && <SocialCard user={user} />}
        {/* The latest data export an admin asked for (shown once there is one). */}
        {can(me, 'users.export') && <ExportCard user={user} />}
      </div>
      {correcting && (
        <BasicsDialog
          user={user}
          part={correcting}
          onClose={() => setCorrecting(null)}
          onDone={(result) => {
            setCorrecting(null);
            storeUser(result.user, ['audit']);
            savedToast(result.sideEffects);
          }}
        />
      )}
      {rejecting && profile && (
        <TextDecisionDialog
          parts={{
            publicUid: user.id,
            name: user.name ?? user.id,
            version: profile.version,
            profile: {
              present: profile.about !== null || profile.job !== null,
              waiting: profile.textState === 'checking',
              state: profile.textState,
            },
            prompts: profile.prompts.map((p) => ({
              position: p.position,
              label: promptLabel(p),
              hasText: p.answer !== null || p.voice !== undefined,
              waiting: p.status === 'checking',
              state: p.status,
            })),
            opener: opener ? { waiting: opener.status === 'checking', state: opener.status } : null,
          }}
          onClose={() => setRejecting(false)}
          onStale={() => {
            setRejecting(false);
            void queryClient.invalidateQueries({
              queryKey: queryKeys.user(user.id),
            });
          }}
          onDone={(result) => {
            setRejecting(false);
            decided(result, 'texts.rejected');
          }}
        />
      )}
    </div>
  );
}

function TextPart({ label, state, reason, children }: { label: string; state: TextState; reason?: string | undefined; children: ReactNode }) {
  const { t } = useI18n();
  if (children === null || children === undefined) return null;
  return (
    <div className="grid gap-2">
      <dt className="flex flex-wrap items-center gap-2 text-[0.8125rem] font-semibold text-secondary-foreground">
        <span dir="auto">{label}</span>
        <StateBadge state={state} />
        {state === 'rejected' && reason && <span className="text-xs font-medium text-destructive">{t(`reason.text.${reason}` as MessageKey)}</span>}
      </dt>
      <dd dir="auto" className="rounded-lg border bg-muted/60 px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap text-foreground">
        {children}
      </dd>
    </div>
  );
}

/** "Correct" beside a birth date or a gender (users.basics); its accessible name says which. */
function CorrectButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <Button size="sm" variant="ghost" className="ms-2 -me-2" aria-label={label} onClick={onClick}>
      <PencilLine aria-hidden="true" />
      {t('basics.correct')}
    </Button>
  );
}

/** One fact of the details card: its name at the start, the value at the end, a hairline between rows. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="shrink-0 text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-end font-medium">{children}</dd>
    </div>
  );
}
