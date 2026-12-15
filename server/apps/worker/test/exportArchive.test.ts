import { FakeObjectStorage, type MediaStore } from '@app/shared/server';
import { describe, expect, it } from 'vitest';
import { ArchiveEntries } from '../src/export/job.js';

/** A store that counts the reads. */
class CountingStorage extends FakeObjectStorage {
  reads = 0;
  override async getObject(...args: Parameters<FakeObjectStorage['getObject']>): ReturnType<FakeObjectStorage['getObject']> {
    this.reads += 1;
    return super.getObject(...args);
  }
}

/**
 * The archive's budget, without a database: a file that fits is fetched
 * and kept; once the budget is all but spent, the rest is named for
 * README.txt without being fetched.
 */
describe('the export archive budget', () => {
  it('stops fetching files once less than its floor is left, and names them as not fitting', async () => {
    const storage = new CountingStorage();
    const media: MediaStore = { storage, privateBucket: 'uploads', mediaBucket: 'media', urls: null };
    for (const key of ['a', 'b']) await storage.putObject('uploads', key, new Uint8Array(300_000), { contentType: 'image/webp' });
    await storage.putObject('uploads', 'c', new Uint8Array(500_000), { contentType: 'image/webp' });
    // 1 MiB: a floor of 1 KiB.
    const archive = new ArchiveEntries(media, 1024 * 1024);

    expect(await archive.file('chat-media/a.webp', 'uploads', 'a')).toBe(true);
    expect(await archive.file('chat-media/b.webp', 'uploads', 'b')).toBe(true);
    expect(storage.reads).toBe(2);
    // Fetched, but more than what is left: named, not kept.
    expect(await archive.file('chat-media/c.webp', 'uploads', 'c')).toBe(false);
    expect(storage.reads).toBe(3);

    // Filled to within the floor: the next file is named without a read.
    archive.add({ name: 'filler.bin', data: new Uint8Array(1024 * 1024 - 600_000 - 3 * 200 - 500), compress: false });
    expect(await archive.file('chat-media/d.webp', 'uploads', 'a')).toBe(false);
    expect(storage.reads).toBe(3);
    expect(archive.leftOut).toEqual([
      { name: 'chat-media/c.webp', why: 'archive_full' },
      { name: 'chat-media/d.webp', why: 'archive_full' },
    ]);
  });
});
