import { useEffect } from 'react';
import { decisionTurns } from './decisions';

/** The two halves of a double press are closer than this, in time and on the screen. */
const DOUBLE_MS = 400;
const NEAR_PX = 24;

interface Press {
  at: number;
  x: number;
  y: number;
  /** What was pressed. */
  on: Element | null;
  /** Nothing had been decided by it yet. */
  turns: number;
}

let last: Press | null = null;
let stray = false;

const thingAt = (target: EventTarget | null): Element | null => (target instanceof Element ? (target.closest('label, button, a') ?? target) : null);

function onDown(event: PointerEvent): void {
  const { clientX: x, clientY: y } = event;
  // A press without a place (a reading aid) is never the half of another.
  const second = last !== null && (x !== 0 || y !== 0) && event.timeStamp - last.at < DOUBLE_MS && Math.hypot(x - last.x, y - last.y) < NEAR_PX;
  stray = second && (thingAt(event.target) !== last?.on || decisionTurns() !== last.turns);
  if (stray) event.stopPropagation();
}

function onClick(event: MouseEvent): void {
  if (stray && last && event.detail > 0) {
    last.at = event.timeStamp;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  last = { at: event.timeStamp, x: event.clientX, y: event.clientY, on: thingAt(event.target), turns: decisionTurns() };
}

/**
 * Many people press twice where once is meant. Where decisions are taken the
 * first half already changes what stands under the finger: a sheet of
 * reasons rises there, or the next photo takes the place of the decided one.
 * The second half would give a reason nobody chose, or decide about somebody
 * nobody looked at: it is taken for nothing, on the page the first half led
 * to as well. Pressing «next» fast stays what it is: the same button, and
 * nothing was decided.
 */
export function useSinglePresses(): void {
  useEffect(() => {
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('click', onClick, true);
    };
  }, []);
}

export function resetPressesForTests(): void {
  last = null;
  stray = false;
}
