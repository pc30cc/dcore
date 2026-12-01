import { storageServed } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasDatabase, migratedDatabase, type TestDatabase } from './db.js';

/**
 * What a mirror holds has two homes: SQL `storage_served` (migration 0042,
 * which every statement that asks "served?" calls: the delete claim, re-copy
 * requests, walk pages, copy runs) and its TypeScript mirror (`storageServed`,
 * for fakes and tests). Both answer the same on every combination of photo
 * status, width, labels and account status, on the real migrations.
 */

describe.skipIf(!hasDatabase)('storage_served: SQL and its TypeScript mirror agree (PostgreSQL)', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await migratedDatabase();
  }, 90_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('on every photo status 1-4, width null or set, labels 0-15 and account status 1-8', async () => {
    const { rows } = await db.admin.query<{ s: number; w: number | null; f: number; a: number; v: boolean }>(
      `SELECT s, w, f, a, storage_served(s::smallint, w::smallint, f::smallint, a::smallint) AS v
         FROM generate_series(1, 4) s
        CROSS JOIN (VALUES (NULL::integer), (1080)) AS widths(w)
        CROSS JOIN generate_series(0, 15) f
        CROSS JOIN generate_series(1, 8) a`,
    );
    expect(rows).toHaveLength(4 * 2 * 16 * 8);
    let served = 0;
    for (const row of rows) {
      expect(row.v, `${row.s}/${row.w}/${row.f}/${row.a}`).toBe(storageServed(row.s, row.w, row.f, row.a));
      if (row.v) served += 1;
    }
    expect(served).toBeGreaterThan(0);
    // A missing account (a photo row gone) reads NULL: callers coalesce it to false.
    const missing = await db.admin.query<{ v: boolean | null }>(`SELECT storage_served(3::smallint, 1080::smallint, 0::smallint, NULL) AS v`);
    expect(missing.rows[0]!.v).toBeNull();
  });
});
