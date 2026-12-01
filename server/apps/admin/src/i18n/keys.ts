import type { en } from './catalog/en';

/** A key of the panel's strings (English is the reference: every language has the same keys). */
export type MessageKey = keyof typeof en;
export type Messages = Readonly<Record<MessageKey, string>>;
