/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as backend from "../backend.js";
import type * as corpus from "../corpus.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as lib_corpusText from "../lib/corpusText.js";
import type * as lib_logEntry from "../lib/logEntry.js";
import type * as lib_pageError from "../lib/pageError.js";
import type * as limits from "../limits.js";
import type * as log from "../log.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  backend: typeof backend;
  corpus: typeof corpus;
  crons: typeof crons;
  http: typeof http;
  "lib/corpusText": typeof lib_corpusText;
  "lib/logEntry": typeof lib_logEntry;
  "lib/pageError": typeof lib_pageError;
  limits: typeof limits;
  log: typeof log;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
