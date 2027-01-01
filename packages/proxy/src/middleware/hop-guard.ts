import { createMiddleware } from "hono/factory";
import type { RuntimeMode } from "../lib/version";

const HOP_INT_RE = /^\d+$/;

export function hopGuardMiddleware(mode: RuntimeMode) {
  return createMiddleware(async (c, next) => {
    const raw = c.req.header("x-raven-hop");
    let hop = 0;
    if (raw !== undefined && raw.trim() !== "") {
      const trimmed = raw.trim();
      if (!HOP_INT_RE.test(trimmed)) {
        c.header("X-Raven-Pre-Dispatch", "1");
        return c.json(
          { error: { type: "invalid_request_error", message: "Invalid X-Raven-Hop header" } },
          400,
        );
      }
      hop = Number.parseInt(trimmed, 10);
    }

    if (hop >= 2 || (mode !== "proxy" && hop >= 1)) {
      c.header("X-Raven-Pre-Dispatch", "1");
      return c.json(
        {
          error: {
            type: "loop_detected",
            message: "Request loop detected across Raven nodes",
          },
        },
        508,
      );
    }

    c.set("ravenHop", hop);
    await next();
  });
}
