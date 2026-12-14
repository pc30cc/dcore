import type { FastifyPluginAsync } from 'fastify';
import { adminAnnouncementRoutes } from '../adminAnnouncements.js';
import { adminCampaignRoutes } from '../adminCampaigns.js';
import { adminDeckRoutes } from '../adminDeck.js';
import { adminFlagRoutes } from '../adminFlags.js';
import { adminReferralRoutes } from '../adminReferrals.js';
import { adminSocialRoutes } from '../adminSocial.js';
import { announcementEventRoutes } from '../announcementEvents.js';
import { campaignOpenRoutes } from '../campaignOpen.js';
import { referralRoutes } from '../referral.js';
import { socialModeRoutes } from '../socialMode.js';
import { socialPlansRoutes } from '../socialPlans.js';

/**
 * The growth area of the admin API. The area's route files register inside
 * this plugin (`await app.register(...)`), so `app.ts` holds one line per
 * area and the area's routes stay together.
 */
export const growthAreaRoutes: FastifyPluginAsync = async (app) => {
  // growth
  await app.register(adminCampaignRoutes);
  await app.register(adminAnnouncementRoutes);
  await app.register(adminFlagRoutes);
  await app.register(adminDeckRoutes);
  await app.register(adminReferralRoutes);
  await app.register(adminSocialRoutes);
  // The app's report of an opened campaign push.
  await app.register(campaignOpenRoutes);
  // The app's report of an announcement shown, tapped or closed.
  await app.register(announcementEventRoutes);
  // The app's invite: its code and counts, and a claim.
  await app.register(referralRoutes);
  // The app's social mode: its profile, the map, the people and the waves.
  await app.register(socialModeRoutes);
  // The app's social plans: the list, the own plans, posting, requests and answers.
  await app.register(socialPlansRoutes);
};
