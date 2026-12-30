import { fa as app } from '../locales/app/fa';
import { fa as content } from '../locales/content/fa';
import { fa as control } from '../locales/control/fa';
import { fa as dashboard } from '../locales/dashboard/fa';
import { fa as core } from '../locales/fa';
import { fa as frame } from '../locales/frame/fa';
import { fa as growth } from '../locales/growth/fa';
import { fa as revenue } from '../locales/revenue/fa';
import { fa as support } from '../locales/support/fa';
import { fa as system } from '../locales/system/fa';
import type { Messages } from '../keys';

/** Every string of the panel in this language, composed as English is (catalog/en.ts). */
export const fa: Messages = { ...core, ...frame, ...dashboard, ...content, ...revenue, ...growth, ...app, ...control, ...support, ...system };
