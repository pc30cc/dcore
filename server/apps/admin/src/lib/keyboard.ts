import { useEffect, type MouseEvent } from 'react';

/** Less than this is a browser's own bar coming and going, not a keyboard. */
const KEYBOARD_FROM_PX = 120;

/**
 * Tells the page how much of it the phone's keyboard lies over, as
 * `--keyboard` on the root, so that what is written stays above it. Most
 * browsers make the page itself smaller when the keyboard comes
 * (`interactive-widget` in index.html) and cover nothing. Safari lays the
 * keyboard over the page and moves the page up under it; there the page is
 * brought back to its top once it has made itself as small as what is seen.
 */
export function useKeyboardRoom(): void {
  useEffect(() => {
    const seen = window.visualViewport;
    if (!seen) return;
    const root = document.documentElement;
    let covered = 0;
    const measure = () => {
      // Looked at from near (two fingers apart), less is seen without any keyboard.
      const hidden = seen.scale > 1.01 ? 0 : Math.round(window.innerHeight - seen.height);
      const now = hidden >= KEYBOARD_FROM_PX ? hidden : 0;
      if (now === covered) return;
      covered = now;
      root.style.setProperty('--keyboard', `${now}px`);
      if (now > 0) window.scrollTo(0, 0);
    };
    measure();
    seen.addEventListener('resize', measure);
    return () => {
      seen.removeEventListener('resize', measure);
      root.style.removeProperty('--keyboard');
    };
  }, []);
}

/**
 * For what stands at the foot of the page (`onMouseDown`): a press on one of
 * its buttons leaves the field its focus. Losing it brings a phone's bar of
 * places back at that very moment, the foot moves up, and the press ends
 * beside the button it began on: nothing is sent.
 */
export function keepsField(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest('a, button')) event.preventDefault();
}
