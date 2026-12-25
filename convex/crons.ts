import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("prune tool call log", { hours: 24 }, internal.log.prune, {});
export default crons;
