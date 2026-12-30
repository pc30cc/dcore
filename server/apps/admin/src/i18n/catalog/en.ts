import { en as app } from '../locales/app/en';
import { en as content } from '../locales/content/en';
import { en as control } from '../locales/control/en';
import { en as dashboard } from '../locales/dashboard/en';
import { en as core } from '../locales/en';
import { en as frame } from '../locales/frame/en';
import { en as growth } from '../locales/growth/en';
import { en as revenue } from '../locales/revenue/en';
import { en as support } from '../locales/support/en';
import { en as system } from '../locales/system/en';

/** Every English string of the panel: the core module, then each area's (the reference for every other language). */
export const en = { ...core, ...frame, ...dashboard, ...content, ...revenue, ...growth, ...app, ...control, ...support, ...system };
