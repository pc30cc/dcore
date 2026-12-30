import type { FastifyPluginAsync } from 'fastify';
import { adminBrakeRoutes } from '../adminBrakes.js';
import { adminBrandRoutes } from '../adminBrand.js';
import { adminChangeRoutes } from '../adminChanges.js';
import { adminConfigRoutes } from '../adminConfig.js';
import { adminControlRoutes } from '../adminControls.js';
import { adminProfileReviewRoutes } from '../adminProfileReviews.js';
import { adminProviderRoutes } from '../adminProviders.js';
import { adminReviewAccountRoutes } from '../adminReviewAccounts.js';
import { adminStorageRoutes } from '../adminStorage.js';

/**
 * The app area of the admin API. The area's route files register inside
 * this plugin (`await app.register(...)`), so `app.ts` holds one line per
 * area and the area's routes stay together.
 */
export const appAreaRoutes: FastifyPluginAsync = async (app) => {
  // app
  await app.register(adminConfigRoutes);
  await app.register(adminControlRoutes);
  await app.register(adminBrakeRoutes);
  await app.register(adminChangeRoutes);
  await app.register(adminBrandRoutes);
  await app.register(adminProviderRoutes);
  await app.register(adminProfileReviewRoutes);
  await app.register(adminStorageRoutes);
  await app.register(adminReviewAccountRoutes);
};
