import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";

// The endpoint is open to anyone, so one limit covers everybody: it caps what a
// runaway client can cost, not what any one person may do. Dhee's busiest day
// before December was under 700 calls.
//
// Every call writes this count, and Dhee sends several at once. Kept in one
// row, a burst of twenty was enough for a call to run out of retries and fail,
// so it is spread over ten. The total can't pass 300; a burst may be told to
// slow down a few calls short of it, when it lands on parts already spent.
export const limiter = new RateLimiter(components.rateLimiter, {
  calls: { kind: "token bucket", rate: 300, period: MINUTE, capacity: 300, shards: 10 },
});
