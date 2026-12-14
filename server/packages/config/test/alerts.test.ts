import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, alertConfigOf, alertEnvShape, checkAlertEnv, parseEnv } from '../src/index.js';

const schema = z.object(alertEnvShape).superRefine((env, ctx) => {
  checkAlertEnv(env, (path, message) => ctx.addIssue({ code: 'custom', path: [path], message }));
});

const TOKEN = '123456789:AAbbCCddEEffGGhhIIjjKKllMMnn_-0123';
const HOOK = 'https://hooks.example.test/p/zz-very-private-path';

function issuesOf(env: Record<string, string>): ConfigError['issues'] {
  try {
    parseEnv(schema, env);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
}

describe('the alert channels in the environment', () => {
  it('sets up nothing when no variable is set (empty values are unset), in Persian by default', () => {
    const config = alertConfigOf(parseEnv(schema, { ALERT_TELEGRAM_BOT_TOKEN: '', ALERT_TELEGRAM_CHAT_ID: '', ALERT_WEBHOOK_URL: '' }));
    expect(config).toEqual({ telegram: null, webhookUrl: null, locale: 'fa' });
  });

  it('reads a Telegram bot with its chat, a webhook and the language', () => {
    expect(alertConfigOf(parseEnv(schema, { ALERT_TELEGRAM_BOT_TOKEN: TOKEN, ALERT_TELEGRAM_CHAT_ID: '-1001234567890', ALERT_LOCALE: 'tr' }))).toEqual({
      telegram: { botToken: TOKEN, chatId: '-1001234567890' },
      webhookUrl: null,
      locale: 'tr',
    });
    expect(alertConfigOf(parseEnv(schema, { ALERT_TELEGRAM_BOT_TOKEN: TOKEN, ALERT_TELEGRAM_CHAT_ID: '@ops_alerts' })).telegram?.chatId).toBe('@ops_alerts');
    expect(alertConfigOf(parseEnv(schema, { ALERT_WEBHOOK_URL: HOOK, ALERT_LOCALE: 'en' }))).toEqual({ telegram: null, webhookUrl: HOOK, locale: 'en' });
  });

  it('wants the token and the chat together', () => {
    expect(issuesOf({ ALERT_TELEGRAM_BOT_TOKEN: TOKEN }).map((issue) => issue.variable)).toEqual(['ALERT_TELEGRAM_CHAT_ID']);
    expect(issuesOf({ ALERT_TELEGRAM_CHAT_ID: '12345' }).map((issue) => issue.variable)).toEqual(['ALERT_TELEGRAM_CHAT_ID']);
  });

  it('takes the webhook\'s scheme in any case', () => {
    expect(alertConfigOf(parseEnv(schema, { ALERT_WEBHOOK_URL: 'HTTPS://hooks.example.test/p' })).webhookUrl).toBe('HTTPS://hooks.example.test/p');
  });

  it('refuses a webhook carrying a user name or password, naming the variable only', () => {
    for (const url of ['https://zz-user:zz-pass@hooks.example.test/p', 'https://zz-user@hooks.example.test/p', 'https://:zz-pass@hooks.example.test/p']) {
      const issues = issuesOf({ ALERT_WEBHOOK_URL: url });
      expect(issues).toEqual([{ variable: 'ALERT_WEBHOOK_URL', message: 'must not carry a user name or password' }]);
      let thrown: unknown = null;
      try {
        parseEnv(schema, { ALERT_WEBHOOK_URL: url });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ConfigError);
      const text = `${(thrown as ConfigError).message} ${JSON.stringify(thrown)}`;
      for (const part of ['zz-user', 'zz-pass', 'hooks.example.test']) expect(text).not.toContain(part);
    }
  });

  it('refuses a plain-HTTP webhook, a malformed token or chat and an unknown language, without echoing a value', () => {
    const issues = issuesOf({
      ALERT_TELEGRAM_BOT_TOKEN: 'not a token zz-secret-value',
      ALERT_TELEGRAM_CHAT_ID: 'chat with spaces',
      ALERT_WEBHOOK_URL: 'http://hooks.example.test/p/zz-very-private-path',
      ALERT_LOCALE: 'de',
    });
    expect(issues.map((issue) => issue.variable).sort()).toEqual(['ALERT_LOCALE', 'ALERT_TELEGRAM_BOT_TOKEN', 'ALERT_TELEGRAM_CHAT_ID', 'ALERT_WEBHOOK_URL']);
    const text = JSON.stringify(issues);
    expect(text).not.toContain('zz-secret-value');
    expect(text).not.toContain('zz-very-private-path');
    expect(text).not.toContain('chat with spaces');
  });
});
