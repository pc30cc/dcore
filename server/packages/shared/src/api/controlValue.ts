import { z } from 'zod';

/** A control's value, whatever its kind; its own entry says what fits (`controlProblem`). */
export const controlValueSchema = z.union([
  z.boolean(),
  z.number(),
  z.string().max(500),
  z.array(z.string().max(500)).max(100),
  z.strictObject({ order: z.array(z.string().max(80)).max(100), off: z.array(z.string().max(80)).max(100) }),
  z.record(z.string().max(40), z.string().max(500)),
]);
