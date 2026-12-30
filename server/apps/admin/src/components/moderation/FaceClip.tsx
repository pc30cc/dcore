import type { VerificationPrompt } from '@app/shared';
import { ArrowLeft, ArrowRight, Eye, LoaderCircle, Lock, RotateCw, Smile, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiFile } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { asApiError, isAbort, type ApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { cn } from '@/lib/utils';

/** A clip is fetched once its check has stayed on screen this long: passing by opens, and records, nothing. */
const SETTLE_MS = 250;

/**
 * The clip of a face check on screen, looped and silent. Its bytes are asked
 * of the API, which records each view, and are let go with the check; they
 * never come from a link. `onWatch` names the check while its clip is there:
 * only that one can be said yes to.
 */
export function FaceClip({ id, name, onWatch, onGone }: { id: string; name: string; onWatch: (id: string | null) => void; onGone: (failure: ApiError) => void }) {
  const { t } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiError | 'unplayable' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refused = useRef(onGone);
  useEffect(() => {
    refused.current = onGone;
  });

  useEffect(() => {
    const leaving = new AbortController();
    let url: string | null = null;
    async function open() {
      try {
        const clip = await apiFile(`/v1/admin/moderation/faces/${id}/clip`, { method: 'POST', body: {}, accept: 'video/mp4', signal: leaving.signal });
        if (leaving.signal.aborted) return;
        url = URL.createObjectURL(clip);
        setSrc(url);
        onWatch(id);
      } catch (error) {
        if (leaving.signal.aborted || isAbort(error)) return;
        const failed = asApiError(error);
        if (failed.code === 'conflict') refused.current(failed);
        else setFailure(failed);
      }
    }
    const timer = window.setTimeout(() => void open(), SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      leaving.abort();
      if (url) URL.revokeObjectURL(url);
      onWatch(null);
    };
  }, [id, attempt, onWatch]);

  if (failure) {
    return (
      <div role="alert" className="grid justify-items-center gap-2 px-3 text-center text-sm">
        <p className="font-medium text-white">{t('faces.clip.failed')}</p>
        {failure !== 'unplayable' && (
          <p className="text-xs leading-relaxed">
            <Worded text={(t, lang) => problemText(failure, t, lang)} />
          </p>
        )}
        <Button
          variant="outline"
          size="sm"
          className="mt-1 text-foreground"
          onClick={() => {
            setFailure(null);
            setSrc(null);
            setAttempt((n) => n + 1);
          }}
        >
          <RotateCw aria-hidden="true" />
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!src) {
    return (
      <span role="status">
        <LoaderCircle className="size-6 animate-spin" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{t('common.loading')}</span>
      </span>
    );
  }
  return (
    <video
      src={src}
      autoPlay
      loop
      muted
      playsInline
      controls
      disablePictureInPicture
      aria-label={t('faces.clip', { name })}
      className="absolute inset-0 size-full object-contain"
      onError={() => {
        setFailure('unplayable');
        onWatch(null);
      }}
    />
  );
}

/** In the clip's place for an admin who may see who waits, but not the clips. */
export function LockedFaceClip() {
  const { t } = useI18n();
  return (
    <div className="grid justify-items-center gap-2 px-3 text-center text-xs leading-relaxed sm:text-sm">
      <Lock className="size-5" strokeWidth={1.75} aria-hidden="true" />
      <p>{t('faces.clip.locked', { permission: t('permission.users.verify') })}</p>
    </div>
  );
}

/** A turn as the clip shows it: the file is no mirror, so a head that turns to the person's own right goes to the left of the picture (`facePrompt.*` says so too). */
const moveIcon: Readonly<Record<VerificationPrompt, LucideIcon>> = { turn_right: ArrowLeft, turn_left: ArrowRight, smile: Smile, blink: Eye };

/** The movements the person was asked to make, in their order. */
export function FaceMoves({ prompts, className }: { prompts: readonly VerificationPrompt[]; className?: string }) {
  const { t, locale } = useI18n();
  return (
    <ol className={cn('flex flex-wrap items-center gap-x-5 gap-y-1', className)}>
      {prompts.map((prompt, i) => {
        const Icon = moveIcon[prompt];
        return (
          <li key={prompt} className="flex items-center gap-1.5 font-semibold">
            <span aria-hidden="true" className="text-xs font-medium text-muted-foreground tabular-nums">
              {formatNumber(i + 1, locale)}
            </span>
            <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
            {t(`facePrompt.${prompt}` as MessageKey)}
          </li>
        );
      })}
    </ol>
  );
}
