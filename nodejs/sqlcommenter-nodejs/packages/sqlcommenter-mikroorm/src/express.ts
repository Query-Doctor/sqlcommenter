import { als } from "./als.js";
import type { RequestContext } from "./request-context.js";

/**
 * The parts of an Express request this middleware reads. Typed structurally, so the package
 * needs no dependency on `express` or `@types/express`, and Express 4 and 5 both fit.
 */
export interface ExpressLikeRequest {
  method: string;
  baseUrl?: string;
  route?: { path?: unknown };
}

export interface SqlcommenterExpressOptions<Req extends ExpressLikeRequest = ExpressLikeRequest> {
  /**
   * Extra fields to add to every query's context, merged over the default `method` (e.g. a
   * tenant id). Runs once per request, when the middleware runs.
   */
  context?: (request: Req) => Record<string, unknown>;
}

/**
 * The matched route pattern, mount path included (`/api` + `/items/:id`), or undefined until
 * a route has matched. Express only sets `req.route` while a route's handlers run, so this is
 * read when each query runs, not when the middleware does.
 *
 * `req.baseUrl` is the path a router was mounted at as it matched this request, so a mount
 * path with parameters (`app.use("/users/:id", router)`) contributes its values, not its pattern.
 */
function matchedRoute(request: ExpressLikeRequest): string | undefined {
  const path = request.route?.path;
  if (path === undefined || path === null) return undefined;
  return `${request.baseUrl ?? ""}${String(path)}`;
}

/**
 * Express middleware that tags every query issued during a request with its `method` and, once
 * a route has matched, its `route` pattern (plus anything returned by `options.context`).
 *
 * Register it with `app.use` before your routes and before any middleware that issues queries.
 * Queries issued before a route matches (in global middleware) and requests no route matches
 * carry no `route`: Express hasn't chosen one, and a raw path would make a route per URL.
 *
 * Works with Express 4 and 5.
 *
 * @example
 * ```ts
 * import { sqlcommenterExpress } from "@query-doctor/sqlcommenter-mikroorm/express";
 *
 * app.use(sqlcommenterExpress());
 * app.get("/items/:id", handler); // its queries carry route='/items/:id'
 * ```
 */
export function sqlcommenterExpress<Req extends ExpressLikeRequest = ExpressLikeRequest>(
  options: SqlcommenterExpressOptions<Req> = {},
) {
  return (request: Req, _response: unknown, next: () => unknown): void => {
    const extra = options.context?.(request);
    // `route` is added below as a getter, so the literal has none yet.
    const context = { method: request.method, ...extra } as RequestContext;
    // A getter, enumerable so the query patch's `for...in` over the context sees it: the patch
    // reads the context when each query runs, by which time the handler's route has matched.
    // A `route` from `options.context` wins, as it does in the Fastify plugin.
    if (!extra || !("route" in extra)) {
      Object.defineProperty(context, "route", {
        enumerable: true,
        configurable: true,
        get: () => matchedRoute(request),
      });
    }
    als.run(context, next);
  };
}

export default sqlcommenterExpress;

export type { RequestContext } from "./request-context.js";
