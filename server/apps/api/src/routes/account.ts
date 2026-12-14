import type { FastifyPluginAsync } from 'fastify';
import { configRoutes } from './config.js';
import { deviceRoutes } from './devices.js';
import { locationRoutes } from './location.js';
import { meRoutes } from './me.js';
import { moderationRoutes } from './moderation.js';
import { realtimeRoutes } from './realtime.js';
import { supportRoutes } from './support.js';
import { travelRoutes } from './travel.js';

/** The configuration, own-account, location, travel, device, realtime-token, moderation and support routes. */
export const accountRoutes: FastifyPluginAsync = async (app) => {
  await app.register(configRoutes);
  await app.register(meRoutes);
  await app.register(locationRoutes);
  await app.register(travelRoutes);
  await app.register(deviceRoutes);
  await app.register(realtimeRoutes);
  await app.register(moderationRoutes);
  await app.register(supportRoutes);
};
