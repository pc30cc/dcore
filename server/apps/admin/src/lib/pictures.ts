import { PICTURE_LIMITS, pictureUploadMimes, type AdminPicture, type AdminPictureList, type AdminPictureUploadResult } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from './api';
import { ApiError, asApiError } from './http';
import { problemText } from './problemText';
import { queryClient } from './queries';
import { runtimeConfig } from './runtimeConfig';
import { showToast } from './toast';

/**
 * The panel's picture library (`/v1/admin/pictures`): the pictures the app
 * shows, each added once and then chosen wherever a setting takes one. A
 * setting holds a picture's path; the file comes from the API itself.
 */

export const PICTURES_KEY = ['content', 'pictures'] as const;

/** Where the panel reads a picture of the library: on the API it talks to. */
export function pictureUrl(path: string): string {
  const read = runtimeConfig();
  return read.ok ? `${read.config.apiOrigin}${path}` : path;
}

/** The settings that show pictures, in the panel's words; one without words goes by its key. */
const USES: Readonly<Partial<Record<string, MessageKey>>> = {
  'app.seasons': 'pictures.use.app.seasons',
};

export function pictureUse(key: string): MessageKey | undefined {
  return USES[key];
}

/** Every picture, the newest first. Read again on each visit: a setting saved meanwhile may show another one. */
export function usePictures(enabled = true) {
  return useQuery({
    queryKey: PICTURES_KEY,
    enabled,
    refetchOnMount: 'always',
    queryFn: ({ signal }) => apiRequest<AdminPictureList>('/v1/admin/pictures', { signal }),
  });
}

/** A picture as a write answered it: in its place in the list, a new one first. */
function keepPicture(picture: AdminPicture): void {
  queryClient.setQueryData<AdminPictureList>(PICTURES_KEY, (list) => {
    if (!list) return list;
    const known = list.items.some((item) => item.id === picture.id);
    return { ...list, items: known ? list.items.map((item) => (item.id === picture.id ? picture : item)) : [picture, ...list.items] };
  });
}

export async function renamePicture(id: string, name: string): Promise<AdminPicture> {
  const { picture } = await apiRequest<{ picture: AdminPicture }>(`/v1/admin/pictures/${id}`, { method: 'PATCH', body: { name } });
  keepPicture(picture);
  return picture;
}

export async function deletePicture(id: string): Promise<void> {
  await apiRequest<void>(`/v1/admin/pictures/${id}`, { method: 'DELETE' });
  queryClient.setQueryData<AdminPictureList>(PICTURES_KEY, (list) => list && { ...list, items: list.items.filter((item) => item.id !== id) });
}

async function uploadPicture(file: Blob, name: string): Promise<AdminPictureUploadResult> {
  const result = await apiRequest<AdminPictureUploadResult>(`/v1/admin/pictures?name=${encodeURIComponent(name)}`, { method: 'POST', body: file });
  keepPicture(result.picture);
  return result;
}

// ─── From a file of the admin's ─────────────────────────────────────────────

/** A file this light goes as it is; a heavier one is drawn anew, so that adding one from a phone takes a moment. */
const LIGHT_BYTES = 1024 * 1024;
const TAKEN: readonly string[] = pictureUploadMimes;

/** The size a picture is kept at: scaled down into the library's box, never up. */
export function keptSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PICTURE_LIMITS.width / width, PICTURE_LIMITS.height / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A picture's first name, from its file's; null when nothing is left of it. */
export function pictureNameOf(fileName: string): string | null {
  const name = fileName
    .replace(/\.[^.]{1,5}$/, '')
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, PICTURE_LIMITS.nameMax)
    // Half of a pair the cut went through.
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();
  return name === '' ? null : name;
}

const unreadable = () => new ApiError(422, 'field_invalid', 'The picture could not be opened.', [{ in: 'body', pointer: '', code: 'picture_unreadable', message: 'The picture could not be opened.' }]);

/**
 * A file as the library takes it: any picture this browser can open (an
 * iPhone's own format in Safari, say), no larger than the library keeps it.
 */
export async function preparePicture(file: Blob): Promise<Blob> {
  const opened = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!opened) throw unreadable();
  try {
    const { width, height } = keptSize(opened.width, opened.height);
    if (width === opened.width && file.size <= LIGHT_BYTES && TAKEN.includes(file.type)) return file;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const pen = canvas.getContext('2d');
    if (!pen) throw unreadable();
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(opened, 0, 0, width, height);
    // A browser that cannot write WebP answers a PNG: the library takes both.
    const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92));
    if (!drawn) throw unreadable();
    return drawn;
  } finally {
    opened.close();
  }
}

/** Adding pictures from files, one after another; `progress` while it goes on. A file that is refused is said so, and the next one goes on. */
export function usePictureUpload(): { upload: (files: readonly File[]) => Promise<AdminPicture[]>; progress: { at: number; of: number } | null } {
  const { t } = useI18n();
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);

  async function upload(files: readonly File[]): Promise<AdminPicture[]> {
    if (progress || files.length === 0) return [];
    const taken: AdminPicture[] = [];
    let added = 0;
    try {
      for (const [index, file] of files.entries()) {
        setProgress({ at: index + 1, of: files.length });
        try {
          const result = await uploadPicture(await preparePicture(file), pictureNameOf(file.name) ?? t('pictures.untitled'));
          taken.push(result.picture);
          if (result.added) added += 1;
        } catch (error) {
          const failure = asApiError(error);
          showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
          // Only the file was the trouble: the others may be fine.
          if (failure.code !== 'field_invalid') break;
        }
      }
    } finally {
      setProgress(null);
    }
    const [first] = taken;
    if (added > 1) showToast((t) => t('pictures.addedManyToast', { n: added }));
    else if (added === 1) showToast((t) => t('pictures.addedToast'));
    else if (first) showToast((t) => t('pictures.alreadyToast', { name: first.name }), 'info', 6_000);
    return taken;
  }

  return { upload, progress };
}
