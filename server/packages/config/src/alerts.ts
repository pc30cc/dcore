import { z } from 'zod';
import { envUrl } from './env.js';

/** A URL with no user name or password (one that does not parse is left to the URL check). */
function withoutCredentials(value: string): boolean {
  try {
    const url = new URL(value);
    return url.username === '' && url.password === '';
  } catch {
    return true;
  }
}

/**
 * The alert channels (the API and the worker read the same four):
 * a Telegram bot and chat, and/or an HTTPS webhook. None set: no alert check
 * runs. The token and the URL are secrets: they never leave the process's
 * settings (no log, no store, no panel).
 */
export const alertEnvShape = {
  /** The bot that sends the alerts (`<id>:<secret>`); comes with ALERT_TELEGRAM_CHAT_ID. */
  ALERT_TELEGRAM_BOT_TOKEN: z
    .string()
    .regex(/^[0-9]{3,20}:[A-Za-z0-9_-]{20,100}$/, 'must be a Telegram bot token (<digits>:<letters, digits, _ or ->)')
    .optional(),
  /** The chat it writes to: a numeric id (a group's starts with -) or @channel. */
  ALERT_TELEGRAM_CHAT_ID: z
    .string()
    .regex(/^(-?[0-9]{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/, 'must be a chat id (digits, - for a group) or @channel')
    .optional(),
  /**
   * Receives each alert as a JSON POST `{ kind, state, title, detail, at }`;
   * HTTPS only (the scheme in any case), with no user name or password in it.
   */
  ALERT_WEBHOOK_URL: envUrl(['https']).refine(withoutCredentials, { error: 'must not carry a user name or password' }).optional(),
  /** The language of the alert texts. */
  ALERT_LOCALE: z.enum(['fa', 'en', 'tr']).default('fa'),
};

export interface AlertEnv {
  ALERT_TELEGRAM_BOT_TOKEN?: string | undefined;
  ALERT_TELEGRAM_CHAT_ID?: string | undefined;
  ALERT_WEBHOOK_URL?: string | undefined;
  ALERT_LOCALE: 'fa' | 'en' | 'tr';
}

export interface AlertConfig {
  telegram: { botToken: string; chatId: string } | null;
  webhookUrl: string | null;
  locale: 'fa' | 'en' | 'tr';
}

/** The two Telegram variables come together (checked in each process's schema; names only, never values). */
export function checkAlertEnv(env: AlertEnv, addIssue: (path: string, message: string) => void): void {
  if ((env.ALERT_TELEGRAM_BOT_TOKEN === undefined) !== (env.ALERT_TELEGRAM_CHAT_ID === undefined)) {
    addIssue('ALERT_TELEGRAM_CHAT_ID', 'ALERT_TELEGRAM_BOT_TOKEN and ALERT_TELEGRAM_CHAT_ID come together');
  }
}

export function alertConfigOf(env: AlertEnv): AlertConfig {
  return {
    telegram:
      env.ALERT_TELEGRAM_BOT_TOKEN !== undefined && env.ALERT_TELEGRAM_CHAT_ID !== undefined
        ? { botToken: env.ALERT_TELEGRAM_BOT_TOKEN, chatId: env.ALERT_TELEGRAM_CHAT_ID }
        : null,
    webhookUrl: env.ALERT_WEBHOOK_URL ?? null,
    locale: env.ALERT_LOCALE,
  };
}
