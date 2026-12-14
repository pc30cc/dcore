import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountView, adminTextQueue, createPool, profileCards, runMigrations, voicePromptRecordingState, type Pool } from '../src/index.js';
import { createTempDatabase, hasDatabase, requireSetup, type TempDatabase } from './support.js';

/**
 * Migration 0047 on the real migrations: a prompt answer is a text or a
 * recording (its id, type and length together), the card carries an
 * approved recording's id, the owner's view and the admin's text queue
 * carry it whatever its state, and the sweep's question (still used? held?)
 * is one statement.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

describe.skipIf(!hasDatabase)('voice prompts (migration 0047)', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    } catch {
      requireSetup(false, 'PostGIS cannot be created in a new database');
      return;
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = createPool({ connectionString: db.url, applicationName: 'db-test', max: 2 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  async function person(): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO users (id, birth_date, status, gender, onboarding_step, country) VALUES (id_next(), '1994-02-03', 3, 1, 50, 'TR') RETURNING id::text`,
    );
    const id = rows[0]!.id;
    await client.query(`INSERT INTO profiles (user_id, display_name, text_state) VALUES ($1, 'Sam', 2)`, [id]);
    return id;
  }

  async function prompt(kind: 1 | 2): Promise<number> {
    return (await client.query<{ id: number }>(`INSERT INTO prompt_defs (kind, i18n) VALUES ($1, '{"en": "Q"}') RETURNING id`, [kind])).rows[0]!.id;
  }

  async function refused(text: string, values: unknown[]): Promise<string | undefined> {
    try {
      await client.query(text, values);
      return undefined;
    } catch (error) {
      return (error as { constraint?: string }).constraint;
    }
  }

  it('takes a text or a whole recording, never both, never a part of one', async () => {
    const uid = await person();
    const voice = await prompt(2);
    const insert = `INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer, audio_id, audio_mt, audio_ms) VALUES ($1, 0, $2, 1, $3, $4, $5, $6)`;
    expect(await refused(insert, [uid, voice, 'Words', '501', 1, 4_000])).toBe('profile_prompts_audio');
    expect(await refused(insert, [uid, voice, null, '501', null, 4_000])).toBe('profile_prompts_audio');
    expect(await refused(insert, [uid, voice, null, null, null, 4_000])).toBe('profile_prompts_audio');
    // Neither an answer nor a recording: refused already by the older answer-or-length rule.
    expect(await refused(insert, [uid, voice, null, null, null, null])).toMatch(/^profile_prompts_(audio|answer)$/);
    expect(await refused(insert, [uid, voice, null, '501', 3, 4_000])).toBe('profile_prompts_audio_mt_check');
    expect(await refused(insert, [uid, voice, null, '501', 2, 4_000])).toBeUndefined();
  });

  it("carries an approved recording on the card, and every recording in the owner's view and the text queue", async () => {
    const uid = await person();
    const [text, heard, waiting] = [await prompt(1), await prompt(2), await prompt(2)];
    await client.query(
      `INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer, audio_id, audio_mt, audio_ms) VALUES
         ($1, 0, $2, 2, 'Night trains', NULL, NULL, NULL),
         ($1, 1, $3, 2, NULL, 9000000000000001, 1, 7420),
         ($1, 2, $4, 1, NULL, 9000000000000002, 2, 3100)`,
      [uid, text, heard, waiting],
    );

    const card = (await profileCards(pool, [uid])).get(uid) as { prompts: unknown[] };
    expect(card.prompts).toEqual([
      { p: text, a: 'Night trains' },
      { p: heard, ms: 7420, m: '9000000000000001' },
    ]);

    const view = await accountView(pool, uid);
    expect(view.kind === 'account' && view.view.prompts).toEqual([
      expect.objectContaining({ position: 0, promptId: text, answer: 'Night trains', status: 2 }),
      expect.objectContaining({ position: 1, promptId: heard, audioId: '9000000000000001', audioMt: 1, audioMs: 7420, status: 2 }),
      expect.objectContaining({ position: 2, promptId: waiting, audioId: '9000000000000002', audioMt: 2, audioMs: 3100, status: 1 }),
    ]);

    const queue = await adminTextQueue(pool, { limit: 50 });
    const mine = queue.find((item) => item.userId === uid)?.texts;
    expect(mine?.prompts.find((p) => p.position === 2)).toMatchObject({ answer: null, audioId: '9000000000000002', audioMs: 3100, status: 1 });
  });

  it('answers whether a recording is still on the profile and whether the account is held, in one statement', async () => {
    const uid = await person();
    const voice = await prompt(2);
    await client.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer, audio_id, audio_mt, audio_ms) VALUES ($1, 0, $2, 1, NULL, 77, 1, 2000)`, [uid, voice]);
    expect(await voicePromptRecordingState(pool, uid, '77')).toEqual({ used: true, held: false });
    expect(await voicePromptRecordingState(pool, uid, '78')).toEqual({ used: false, held: false });
    const other = await person();
    expect(await voicePromptRecordingState(pool, other, '77')).toEqual({ used: false, held: false });
  });
});
