import { act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

/**
 * Looking at things, which jsdom cannot do: an IntersectionObserver the test
 * drives (`look` brings an element into view, `lookAway` takes it out), a
 * picture that loads, a clip that is played to its end or jumped through.
 * And a finger, which presses at a place of the screen: jsdom has none.
 */

class View {
  static readonly all = new Set<View>();
  readonly root = null;
  readonly rootMargin = '';
  readonly scrollMargin = '';
  readonly thresholds = [];
  readonly targets = new Set<Element>();
  constructor(readonly tell: IntersectionObserverCallback) {
    View.all.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    View.all.delete(this);
  }
  takeRecords() {
    return [];
  }
}

/** Before each test that looks: the observer, and clips that take «play» (jsdom's throw). */
export function stubLooking(): void {
  View.all.clear();
  vi.stubGlobal('IntersectionObserver', View);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
}

function bring(target: Element, ratio: number): void {
  const entry = { target, isIntersecting: ratio > 0, intersectionRatio: ratio, intersectionRect: { height: 300 * ratio }, boundingClientRect: target.getBoundingClientRect(), rootBounds: { height: 700 }, time: 0 } as unknown as IntersectionObserverEntry;
  for (const view of [...View.all]) if (view.targets.has(target)) view.tell([entry], view);
}

/** Longer than something has to stand in view to count as looked at. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 340));

/** Brings these into view, whole, and stays a moment. */
export const look = (...targets: Element[]) =>
  act(async () => {
    for (const target of targets) bring(target, 1);
    await aMoment();
  });
/** It goes out of view. */
export const lookAway = (target: Element) => act(() => bring(target, 0));
/** They pass by: in view for less than a moment. */
export const passBy = (...targets: Element[]) =>
  act(async () => {
    for (const target of targets) bring(target, 1);
    for (const target of targets) bring(target, 0);
    await aMoment();
  });

/** What has to be in view of a text for it to count as read: its end. */
export const endOf = (text: Element) => text.querySelector('[data-slot="text-end"]')!;

/** The pictures under `root` arrive. */
export const pictures = (root: ParentNode = document) => act(() => root.querySelectorAll('[data-slot="review-photo"] img').forEach((image) => fireEvent.load(image)));

/** A clip of ten seconds ends, `played` of them really played. */
export function endClip(clip: HTMLMediaElement, played = 10): void {
  Object.defineProperty(clip, 'duration', { configurable: true, value: 10 });
  Object.defineProperty(clip, 'played', { configurable: true, value: { length: 1, start: () => 0, end: () => played } });
  act(() => void fireEvent.ended(clip));
}

/** A finger presses `target`, always at the same place of the screen: a second press right after is the half of a double one. */
export const pressAt = (target: Element) => userEvent.pointer({ keys: '[TouchA]', target, coords: { clientX: 200, clientY: 700 } });
export async function pressTwice(target: Element): Promise<void> {
  await pressAt(target);
  await pressAt(target);
}
/** Long enough after a press for the next one not to be its other half. */
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 420)));
