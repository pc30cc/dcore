import { useEffect, useRef } from 'react';
import { motionBehavior } from '@/lib/useSelectedInView';
import { playedThrough } from '@/lib/useSeen';
import { cn } from '@/lib/utils';

/**
 * A clip as it is judged. Muted, it starts by itself when it comes into
 * view and rests when it leaves it (never where motion is unwelcome), so
 * the look that accepting it asks for costs no press. `onWatched` is told
 * when it has been played to its end; a jump to the end is no look.
 */
export function ReviewClip({ src, poster, label, onWatched, className }: { src: string; poster?: string | undefined; label: string; onWatched: () => void; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const clip = video.current;
    if (!clip || typeof IntersectionObserver === 'undefined' || motionBehavior() === 'auto') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting !== true) clip.pause();
        // Ended is not started again: whoever wants another look presses play.
        else if (!clip.ended) void clip.play().catch(() => undefined);
      },
      { threshold: 0.6 },
    );
    observer.observe(clip);
    return () => observer.disconnect();
  }, [src]);
  return (
    <video
      ref={video}
      key={src}
      src={src}
      poster={poster}
      controls
      muted
      playsInline
      preload="metadata"
      aria-label={label}
      onEnded={(event) => playedThrough(event.currentTarget) && onWatched()}
      className={cn('size-full bg-stage object-contain', className)}
    />
  );
}
