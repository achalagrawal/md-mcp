import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";

// The endpoint is open to anyone, so one limit covers everybody: it caps what a
// runaway client can cost, not what any one person may do. Dhee's busiest day
// before December was under 700 calls.
export const limiter = new RateLimiter(components.rateLimiter, {
  calls: { kind: "token bucket", rate: 300, period: MINUTE, capacity: 300 },
});
