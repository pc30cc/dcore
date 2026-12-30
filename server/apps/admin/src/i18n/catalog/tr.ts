import { tr as app } from '../locales/app/tr';
import { tr as content } from '../locales/content/tr';
import { tr as control } from '../locales/control/tr';
import { tr as dashboard } from '../locales/dashboard/tr';
import { tr as core } from '../locales/tr';
import { tr as frame } from '../locales/frame/tr';
import { tr as growth } from '../locales/growth/tr';
import { tr as revenue } from '../locales/revenue/tr';
import { tr as support } from '../locales/support/tr';
import { tr as system } from '../locales/system/tr';
import type { Messages } from '../keys';

/** Every string of the panel in this language, composed as English is (catalog/en.ts). */
export const tr: Messages = { ...core, ...frame, ...dashboard, ...content, ...revenue, ...growth, ...app, ...control, ...support, ...system };
