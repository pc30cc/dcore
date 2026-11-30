/**
 * The site's home while the product is being built: English only, the same
 * at `/` and at every `/<locale>/`. `{appName}` is filled at build time.
 */
export const home = {
  title: 'Under construction',
  heading: 'Under construction',
  /** Sentences, each kept whole on its own line when the line is short. */
  body: ['We are building something new.', 'Please check back soon.'],
  description: '{appName} is under construction. We are building something new. Please check back soon.',
} as const;
