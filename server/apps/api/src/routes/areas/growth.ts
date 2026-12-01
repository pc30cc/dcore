import type { FastifyPluginAsync } from 'fastify';
import { adminCampaignRoutes } from '../adminCampaigns.js';
import { adminDeckRoutes } from '../adminDeck.js';
import { adminFlagRoutes } from '../adminFlags.js';
import { campaignOpenRoutes } from '../campaignOpen.js';

/**
 * The growth area of the admin API. The area's route files register inside
 * this plugin (`await app.register(...)`), so `app.ts` holds one line per
 * area and the area's routes stay together.
 */
export const growthAreaRoutes: FastifyPluginAsync = async (app) => {
  // growth
  await app.register(adminCampaignRoutes);
  await app.register(adminFlagRoutes);
  await app.register(adminDeckRoutes);
  // The app's report of an opened campaign push.
  await app.register(campaignOpenRoutes);
};
