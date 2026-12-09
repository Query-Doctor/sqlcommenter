import { als } from "./als.js";
import type { RequestContext } from "./request-context.js";

/**
 * Runs `next` within an AsyncLocalStorage scope carrying the request context, so any query
 * issued during it picks up `route` (and any other provided fields such as `method` and
 * `controller`) without exposing the underlying AsyncLocalStorage API.
 *
 * Returns what `next` returns, so a middleware that must hand back `next()`'s promise (Hono's)
 * can return this call. A callback such as Fastify's `done` or Express's `next` fits as well.
 */
export function withRequestContext<T>(context: RequestContext, next: () => T): T {
  return als.run(context, next);
}

export type { RequestContext, WellKnownFields } from "./request-context.js";
