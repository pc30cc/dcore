import { z } from 'zod';
import { locales } from './localeBasics.js';

export * from './localeBasics.js';
export const localeSchema = z.enum(locales);
