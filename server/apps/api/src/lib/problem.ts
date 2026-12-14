import { adminErrorCodeStatus, adminProblem, errorCodeStatus, isAdminErrorCode, problem, type AdminErrorCode, type ErrorCode, type Problem, type ProblemInit } from '@app/shared';

export interface HttpProblemInit extends ProblemInit {
  /** Response headers that belong to the error, e.g. WWW-Authenticate or Retry-After. */
  headers?: Readonly<Record<string, string>> | undefined;
  cause?: unknown;
  /**
   * A 5xx answered on purpose (maintenance, load shed, a wait that timed
   * out), not a failure: logged without a stack, the code on the request's
   * own line. Real outages of the same code leave it unset.
   */
  expected?: true | undefined;
}

/**
 * An error that becomes an `application/problem+json` response. Throw it from
 * a handler or hook; the error handler renders it. `statusCode` makes Fastify
 * and its plugins treat it like their own HTTP errors. The code is one of the
 * shared catalogue's or, from an admin route, one only the admin API sends.
 */
export class HttpProblem extends Error {
  readonly code: ErrorCode | AdminErrorCode;
  readonly statusCode: number;
  readonly init: HttpProblemInit;

  constructor(code: ErrorCode | AdminErrorCode, init: HttpProblemInit = {}) {
    super(init.detail ?? code, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'HttpProblem';
    this.code = code;
    this.statusCode = init.status ?? (isAdminErrorCode(code) ? adminErrorCodeStatus(code) : errorCodeStatus[code]);
    this.init = init;
  }

  toProblem(requestId: string, instance?: string): Problem {
    const init = { ...this.init, requestId, instance };
    return isAdminErrorCode(this.code) ? adminProblem(this.code, init) : problem(this.code, init);
  }
}
