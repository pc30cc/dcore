import { describe, expect, it } from 'vitest';
import { adminPictureUploadQuerySchema, pictureHashOf, picturePath, picturesIn } from '../src/index.js';

const A = '5b1f8f6f4a3c4d2e9b7a6c5d4e3f2a1b';
const B = '00000000000000000000000000000000';

describe('the library’s pictures', () => {
  it('are named by a path of their own and nothing else', () => {
    expect(pictureHashOf(picturePath(A))).toBe(A);
    for (const other of [`https://api.example.com${picturePath(A)}`, `${picturePath(A)}?x=1`, '/v1/pictures/../me', picturePath(A.toUpperCase()), picturePath(A.slice(1)), '']) {
      expect(pictureHashOf(other), other).toBeUndefined();
    }
  });

  it('are found wherever a setting names them, with their place', () => {
    expect(picturesIn({ list: [{ picture: picturePath(A) }, { picture: null, more: { deep: [picturePath(B), 'text'] } }], n: 3 }, '/value')).toEqual([
      { pointer: '/value/list/0/picture', hash: A },
      { pointer: '/value/list/1/more/deep/0', hash: B },
    ]);
    expect(picturesIn(null)).toEqual([]);
    expect(picturesIn(picturePath(A), '/value')).toEqual([{ pointer: '/value', hash: A }]);
  });

  it('have a name of one line', () => {
    expect(adminPictureUploadQuerySchema.parse({ name: '  هفت‌سین  ' })).toEqual({ name: 'هفت‌سین' });
    for (const name of ['', '   ', 'a\nb', 'x'.repeat(81)]) expect(adminPictureUploadQuerySchema.safeParse({ name }).success, JSON.stringify(name)).toBe(false);
  });
});
