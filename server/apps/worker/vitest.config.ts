import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Files whose assertions are timings (SQL p95 budgets). CI sets `TIMING_TESTS=apart` for the parallel run of every
 * package and runs these files in a step of their own, so the figures measure the queries, not the other suites
 * competing for the runner's CPUs. Without the variable they run with everything else.
 */
const TIMING_FILES = ['test/deckRefill.test.ts'];

export default defineConfig({
  resolve: { conditions: ['@app/source'] },
  ssr: { resolve: { conditions: ['@app/source'] } },
  test: {
    include: ['test/**/*.test.ts'],
    exclude: process.env.TIMING_TESTS === 'apart' ? [...configDefaults.exclude, ...TIMING_FILES] : configDefaults.exclude,
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
