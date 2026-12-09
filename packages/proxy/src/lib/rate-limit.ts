import { logger } from "../util/logger";
import { HTTPError } from "./error";
import type { State } from "./state";

export async function checkRateLimit(state: State) {
  const limit = state.rateLimitSeconds;
  if (limit === null) return;
  const now = Date.now();
  const lastTs = state.lastRequestTimestamp;
  if (!lastTs || (now - lastTs) / 1000 > limit) {
    state.lastRequestTimestamp = now;
    return;
  }
  const waitSec = Math.ceil(limit - (now - lastTs) / 1000);
  if (!state.rateLimitWait) {
    logger.warn(`Rate limit exceeded. Need to wait ${waitSec} more seconds.`);
    throw new HTTPError(`Rate limit exceeded. Try again in ${waitSec} seconds.`, 429, "");
  }
  logger.warn(`Rate limit reached. Waiting ${waitSec} seconds before proceeding...`);
  await Bun.sleep(waitSec * 1000);
  state.lastRequestTimestamp = now;
}
