import type { AdminUserDetail, TextState } from '@app/shared';
import { Check, FileText, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { TextDecisionDialog, type TextDecision } from '@/components/moderation/TextDecisionDialog';
import { PromptAnswer } from '@/components/moderation/VoiceAnswer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { localized } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { SectionCard } from '../SectionCard';

/**
 * What a person wrote about themself: about them, their job, what they
 * answered to the questions (read or heard) and their opening question. An
 * approved text is only read; one that waits or was refused says so. With
 * `moderation.decide` what waits is approved together, or refused part by
 * part with a reason.
 */
export function TextsCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const profile = user.profile;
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
        void queryClient.invalidateQueries({ queryKey: queryKeys.user(user.id) });
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard
      icon={FileText}
      title={t('user.section.texts')}
      actions={
        canDecide && (
          <>
            {waiting && (
              <Button size="sm" variant="outline" onClick={() => void approve()} disabled={busy}>
                <Check aria-hidden="true" />
                {t('texts.approve')}
              </Button>
            )}
            <Button size="sm" variant={waiting ? 'outline' : 'ghost'} onClick={() => setRejecting(true)} disabled={busy}>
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
      {rejecting && profile && (
        <TextDecisionDialog
          parts={{
            publicUid: user.id,
            name: user.name ?? t('users.noName'),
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
            void queryClient.invalidateQueries({ queryKey: queryKeys.user(user.id) });
          }}
          onDone={(result) => {
            setRejecting(false);
            decided(result, 'texts.rejected');
          }}
        />
      )}
    </SectionCard>
  );
}

function TextPart({ label, state, reason, children }: { label: string; state: TextState; reason?: string | undefined; children: ReactNode }) {
  const { t } = useI18n();
  if (children === null || children === undefined) return null;
  return (
    <div className="grid gap-1">
      <dt className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] leading-6 text-muted-foreground">
        <span dir="auto">{label}</span>
        {state !== 'approved' && (
          <Badge variant={state === 'checking' ? 'warning' : 'destructive'} dot>
            {t(`textState.${state}` as MessageKey)}
          </Badge>
        )}
        {state === 'rejected' && reason && <span className="font-medium text-destructive">{t(`reason.text.${reason}` as MessageKey)}</span>}
      </dt>
      <dd dir="auto" className="text-[0.9375rem] leading-7 break-words whitespace-pre-wrap text-foreground">
        {children}
      </dd>
    </div>
  );
}
