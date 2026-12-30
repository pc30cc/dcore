import fp from 'fastify-plugin';

/**
 * Notes that a session's new pair has arrived: the first request with an
 * access token ends the long life of the refresh answer it came with
 * (`RefreshGrace.used`), so from 30 s later the refresh token before it is a
 * reuse again. Once per access token per process, not awaited, never
 * changing an answer; a failed write is tried again by the next request.
 */

export interface PairInUsePluginOptions {
  /** Tokens remembered per process before the set is dropped (default 200,000). */
  cap?: number | undefined;
}

export const pairInUsePlugin = fp<PairInUsePluginOptions>(
  async (app, { cap = 200_000 }) => {
    let noted = new Set<string>();
    app.addHook('onRequest', async (request) => {
      const principal = request.principal;
      if (principal?.kind !== 'app') return;
      // By its own id: two tokens of one session may be signed in the same second.
      if (noted.has(principal.tokenId)) return;
      if (noted.size >= cap) noted = new Set();
      noted.add(principal.tokenId);
      app.refreshGrace.used(principal.sessionId, principal.issuedAt).catch((error: unknown) => {
        noted.delete(principal.tokenId);
        request.log.debug({ err: error }, 'pair in use: not noted');
      });
    });
  },
  { name: 'pair-in-use', fastify: '5.x', dependencies: ['deny-list', 'auth-services'] },
);
