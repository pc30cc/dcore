import type { FastifyPluginAsync } from 'fastify';
import { adminAppTextRoutes } from '../adminAppTexts.js';
import { adminFieldRoutes } from '../adminFields.js';
import { adminHelpRoutes } from '../adminHelp.js';
import { adminPictureRoutes } from '../adminPictures.js';
import { adminPromptRoutes } from '../adminPrompts.js';

/**
 * The content area of the admin API. The area's route files register inside
 * this plugin (`await app.register(...)`), so `app.ts` holds one line per
 * area and the area's routes stay together.
 */
export const contentAreaRoutes: FastifyPluginAsync = async (app) => {
  // content
  await app.register(adminFieldRoutes);
  await app.register(adminPromptRoutes);
  await app.register(adminAppTextRoutes);
  await app.register(adminHelpRoutes);
  await app.register(adminPictureRoutes);
};
