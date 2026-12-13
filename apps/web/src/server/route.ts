import { getDeps } from './context';
import type { WebDeps } from './handlers';
import { json, toErrorResponse } from './http';

/** Route context; `id` is present only on `[id]` routes. */
type RouteContext = { params?: Promise<{ id?: string }> };

/** Wrap a handler: resolve deps, map thrown errors to JSON responses. */
export function handle(
  fn: (deps: WebDeps, request: Request, id: string) => Promise<Response | unknown>,
  successStatus = 200,
) {
  return async (request: Request, context?: RouteContext): Promise<Response> => {
    let deps: WebDeps | undefined;
    try {
      deps = await getDeps();
      // Static routes may receive no params at all.
      const params = context?.params === undefined ? undefined : await context.params;
      const id = params?.id ?? '';
      const result = await fn(deps, request, id);
      return result instanceof Response ? result : json(result, successStatus);
    } catch (error) {
      return toErrorResponse(error, deps?.logger);
    }
  };
}
