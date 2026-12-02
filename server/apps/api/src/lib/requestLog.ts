import type { FastifyRequest } from 'fastify';

/**
 * What a request line says about the request (`req` in Fastify's "incoming
 * request" line and in error lines): its method and the matched route's
 * pattern (`/v1/admin/purchases/:id`), never the path the client sent nor
 * its query string, which carry public ids, purchase and grant ids and
 * search terms. The request id is on every line already (`requestId`).
 *
 * A path that matched no route is logged with each segment that is not a
 * word of some registered route replaced: `:n` for a number, `:id` for
 * anything else, so neither an id nor a mistyped one reaches the log.
 */

/** Segments of an unmatched path kept at most (the rest is cut). */
const MAX_SEGMENTS = 12;
const NUMBER = /^[0-9]+$/;

/** The static segments of every registered route, filled as routes are added (`onRoute`). */
export class RouteWords {
  private readonly words = new Set<string>();

  add(pattern: string): void {
    for (const segment of pattern.split('/')) {
      if (segment.length > 0 && !segment.includes(':') && !segment.includes('*')) this.words.add(segment);
    }
  }

  has(segment: string): boolean {
    return this.words.has(segment);
  }
}

/** A path no route matched, its query string dropped and every unknown segment replaced. */
export function scrubbedPath(url: string, words: RouteWords): string {
  const path = url.split('?')[0] ?? '';
  const segments = path.split('/').filter((segment) => segment.length > 0);
  const kept = segments.slice(0, MAX_SEGMENTS).map((segment) => (words.has(segment) ? segment : NUMBER.test(segment) ? ':n' : ':id'));
  return `/${kept.join('/')}${segments.length > MAX_SEGMENTS ? '/…' : ''}`;
}

type LoggedRequest = Partial<Pick<FastifyRequest, 'method' | 'url'>> & { routeOptions?: { url?: string | undefined } | undefined };

/** The pino serializer of `req`. */
export function requestSerializer(words: RouteWords): (req: LoggedRequest) => Record<string, string | undefined> {
  return (req) => {
    const route = req.routeOptions?.url;
    if (route) return { method: req.method, route };
    return { method: req.method, path: typeof req.url === 'string' ? scrubbedPath(req.url, words) : undefined };
  };
}
