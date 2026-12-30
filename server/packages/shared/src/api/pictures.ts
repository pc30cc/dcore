import { z } from 'zod';
import { idSchema, timeSchema } from './common.js';
import { adminRefSchema } from './adminUsers.js';
import { picturePathSchema } from '../pictures.js';

/** The panel's picture library: what an upload may be, and what is kept of it. */
export const PICTURE_LIMITS = {
  /** An upload's bytes. The panel sends far less: it scales a picture down before it leaves the browser. */
  uploadBytes: 10 * 1024 * 1024,
  /** What a picture is kept as: scaled down to fit, never up. */
  width: 1080,
  height: 2400,
  /** The shorter side of an upload, at least. */
  minSide: 64,
  /** Pictures kept at once. */
  max: 200,
  nameMax: 80,
} as const;

export const pictureUploadMimes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PictureUploadMime = (typeof pictureUploadMimes)[number];

/** A picture's name in the panel: one line, never shown in the app. */
const pictureNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PICTURE_LIMITS.nameMax)
  .refine((value) => !/\p{Cc}/u.test(value), 'one line, no control characters');

export const adminPictureSchema = z.object({
  id: idSchema,
  /** Where the app reads it, on the API's own host; what a setting holds. */
  path: picturePathSchema,
  name: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive(),
  blurhash: z.string(),
  /** The settings (their keys) that show it. */
  usedBy: z.array(z.string()),
  createdAt: timeSchema,
  createdBy: adminRefSchema.nullable(),
});
export type AdminPicture = z.infer<typeof adminPictureSchema>;

/** Every picture, the newest first, and how many may be kept. */
export const adminPictureListSchema = z.object({ items: z.array(adminPictureSchema), max: z.number().int().positive() });
export type AdminPictureList = z.infer<typeof adminPictureListSchema>;

/** The name of an upload (its bytes are the request's body). */
export const adminPictureUploadQuerySchema = z.object({ name: pictureNameSchema });
export const adminPictureParamsSchema = z.object({ id: idSchema });
export const adminPictureRenameSchema = z.strictObject({ name: pictureNameSchema });

/** `added` is false when the library had this very picture already (it is answered under the name it has). */
export const adminPictureUploadResultSchema = z.object({ picture: adminPictureSchema, added: z.boolean() });
export type AdminPictureUploadResult = z.infer<typeof adminPictureUploadResultSchema>;
export const adminPictureResultSchema = z.object({ picture: adminPictureSchema });
