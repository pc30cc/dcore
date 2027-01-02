import type { AdminChatMessage } from '@app/shared';
import { Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/useI18n';
import { apiFile } from '@/lib/api';
import { formatDuration } from '@/lib/format';
import { asApiError } from '@/lib/http';

/** What the two of them sent besides words: a photo or a GIF as it is, a voice message to play. */
export function ChatMedia({ message, file }: { message: AdminChatMessage; file: string }) {
  const { t } = useI18n();
  if (message.photo) return <Photo file={file} photo={message.photo} />;
  if (message.voice) return <Voice file={file} durationMs={message.voice.durationMs} />;
  if (!message.gif) return null;
  const { url, width, height } = message.gif;
  return <img src={url} alt={t('evidence.gif.alt')} width={width} height={height} loading="lazy" referrerPolicy="no-referrer" className="h-auto max-h-64 w-auto max-w-full rounded-lg object-contain" />;
}

type File = { src: string } | { failed: 'gone' | 'later' } | null;

/** A file of the chat, kept in this page's memory alone while its message is on the screen; `null` until it came. */
function useFile(path: string, wanted: boolean, accept: string): { file: File; again: () => void } {
  const [file, setFile] = useState<File>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    const leave = new AbortController();
    let src: string | null = null;
    apiFile(path, { accept, signal: leave.signal }).then(
      (blob) => {
        if (leave.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setFile({ src });
      },
      (error: unknown) => {
        if (!leave.signal.aborted) setFile({ failed: asApiError(error).code === 'not_found' ? 'gone' : 'later' });
      },
    );
    return () => {
      leave.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [path, wanted, accept, turn]);
  return {
    file,
    again: () => {
      setFile(null);
      setTurn((n) => n + 1);
    },
  };
}

/** Whether an element came near the screen (at once where that cannot be watched). */
function useNear<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) return;
    const eye = new IntersectionObserver((seen) => seen.some((it) => it.isIntersecting) && setNear(true), { rootMargin: '300px' });
    eye.observe(ref.current);
    return () => eye.disconnect();
  }, [near]);
  return { ref, near };
}

function Failed({ why, again }: { why: 'gone' | 'later'; again: () => void }) {
  const { t } = useI18n();
  return why === 'gone' ? (
    <span className="text-muted-foreground">{t('chats.media.gone')}</span>
  ) : (
    <Button size="sm" variant="outline" onClick={again}>
      {t('common.retry')}
    </Button>
  );
}

function Photo({ file: path, photo }: { file: string; photo: { width: number; height: number } }) {
  const { t } = useI18n();
  const { ref, near } = useNear<HTMLSpanElement>();
  const { file, again } = useFile(path, near, 'image/*');
  // Its place is kept before it comes, so the messages do not move under the eye.
  const width = Math.min(photo.width, 288, (384 * photo.width) / photo.height);
  return (
    <span ref={ref} className="grid max-w-full place-items-center overflow-hidden rounded-lg bg-accent" style={{ width, aspectRatio: `${photo.width} / ${photo.height}` }}>
      {file === null ? (
        <span className="sr-only">{t('common.loading')}</span>
      ) : 'failed' in file ? (
        <span className="p-2 text-center text-xs">
          <Failed why={file.failed} again={again} />
        </span>
      ) : (
        <a href={file.src} target="_blank" rel="noreferrer" title={t('chats.media.open')} className="block size-full">
          <img src={file.src} alt={t('evidence.photo.alt')} className="size-full object-cover" />
        </a>
      )}
    </span>
  );
}

function Voice({ file: path, durationMs }: { file: string; durationMs: number }) {
  const { t, locale } = useI18n();
  const [asked, setAsked] = useState(false);
  const { file, again } = useFile(path, asked, 'audio/*');
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
        <span>{t('evidence.voice.length', { length: formatDuration(Math.round(durationMs / 1_000), locale) })}</span>
        {file === null ? (
          <Button size="sm" variant="outline" onClick={() => setAsked(true)} disabled={asked}>
            <Play aria-hidden="true" />
            {t('evidence.voice.listen')}
          </Button>
        ) : (
          'failed' in file && <Failed why={file.failed} again={again} />
        )}
      </span>
      {file !== null && 'src' in file && <audio controls autoPlay src={file.src} aria-label={t('evidence.voice.player')} className="h-11 w-full max-w-xs" />}
    </span>
  );
}
