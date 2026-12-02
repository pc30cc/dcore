/**
 * The API's master keys, which the worker never holds: it decodes untrusted images, and the only sealed values it
 * opens are the panel's provider credentials (PROVIDER_KEYS). Its image starts through env-scrub
 * (deploy/scripts/env-scrub.sh), which removes them; this guard fails closed when that did not happen.
 */
export const MASTER_KEY_VARIABLES = [
  'DATA_KEYS',
  'DATA_KEY_ID',
  'HASH_PEPPERS',
  'HASH_PEPPER_KID',
  'AUTH_JWT_PRIVATE_KEY',
  'AUTH_JWT_SECRET',
  'AUTH_JWT_PREVIOUS_SECRET',
  'ORIGINS_SIGNING_KEY',
] as const;

/** The exit status of a refused configuration (EX_CONFIG), as a ConfigError gives. */
export const EX_CONFIG = 78;

export interface EnvGuardOutput {
  error(line: string): void;
  warn(line: string): void;
  exit(code: number): never;
}

const processOutput: EnvGuardOutput = {
  error: (line) => console.error(line),
  warn: (line) => console.warn(line),
  exit: (code) => process.exit(code),
};

/**
 * Runs first in the worker process. In production (NODE_ENV=production) any of the API's master keys in the
 * environment stops the process: one error line naming the variables (never their values) and exit 78. Elsewhere
 * (a local .env shared by the API and the worker) they are deleted from `env` with a warning, so nothing in the
 * process can read them.
 */
export function refuseMasterKeys(env: NodeJS.ProcessEnv = process.env, output: EnvGuardOutput = processOutput): void {
  const present = MASTER_KEY_VARIABLES.filter((name) => env[name] !== undefined);
  if (present.length === 0) return;
  if (env['NODE_ENV'] === 'production') {
    output.error(
      `worker: refusing to start: the environment holds the API's master keys (${present.join(', ')}); the worker image starts through env-scrub, which removes them`,
    );
    output.exit(EX_CONFIG);
  }
  for (const name of present) delete env[name];
  output.warn(`worker: removed the API's master keys from the environment (${present.join(', ')}); the worker never uses them`);
}
