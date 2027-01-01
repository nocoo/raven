import { describe, expect, test } from "bun:test";
import {
  isContainerWebEnabled,
  type ManagedChild,
  resolveContainerServices,
  resolveHealthcheckUrls,
  runHealthcheck,
  type ShutdownSignal,
  supervise,
  validateRuntimeEnvironment,
} from "../container-entrypoint";

function deferred(): {
  promise: Promise<number>;
  resolve(value: number): void;
} {
  let resolvePromise: (value: number) => void = () => {};
  const promise = new Promise<number>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function child(
  name: string,
  stopOnTerm = true,
): {
  process: ManagedChild;
  finish: ReturnType<typeof deferred>["resolve"];
  signals: Array<NodeJS.Signals | number>;
} {
  const completion = deferred();
  const signals: Array<NodeJS.Signals | number> = [];
  return {
    process: {
      name,
      exited: completion.promise,
      kill(signal) {
        signals.push(signal);
        if (stopOnTerm && signal === "SIGTERM") completion.resolve(143);
        if (signal === "SIGKILL") completion.resolve(137);
      },
    },
    finish: completion.resolve,
    signals,
  };
}

function shutdown(): {
  signal: ShutdownSignal;
  terminate(): void;
} {
  let resolveSignal: (value: NodeJS.Signals) => void = () => {};
  const promise = new Promise<NodeJS.Signals>((resolve) => {
    resolveSignal = resolve;
  });
  return {
    signal: { promise, dispose: () => {} },
    terminate: () => resolveSignal("SIGTERM"),
  };
}

describe("container entrypoint", () => {
  test("requires a distinct internal key for direct docker run", () => {
    expect(validateRuntimeEnvironment({})).toContain("RAVEN_INTERNAL_KEY");
    expect(
      validateRuntimeEnvironment({
        RAVEN_INTERNAL_KEY: "   ",
        RAVEN_API_KEY: "client",
      }),
    ).toContain("RAVEN_INTERNAL_KEY");
    expect(
      validateRuntimeEnvironment({
        RAVEN_INTERNAL_KEY: "same",
        RAVEN_API_KEY: "same",
      }),
    ).toContain("must differ");
    expect(
      validateRuntimeEnvironment({
        RAVEN_INTERNAL_KEY: "management",
        RAVEN_API_KEY: "client",
      }),
    ).toBeNull();
  });

  test("turns an unexpected zero exit into a failure and stops its peer", async () => {
    const proxy = child("proxy");
    const dashboard = child("dashboard");
    const stop = shutdown();
    const result = supervise([proxy.process, dashboard.process], stop.signal, 10);

    proxy.finish(0);

    await expect(result).resolves.toBe(1);
    expect(dashboard.signals).toContain("SIGTERM");
  });

  test("preserves a non-zero child failure", async () => {
    const proxy = child("proxy");
    const dashboard = child("dashboard");
    const stop = shutdown();
    const result = supervise([proxy.process, dashboard.process], stop.signal, 10);

    proxy.finish(7);

    await expect(result).resolves.toBe(7);
    expect(dashboard.signals).toContain("SIGTERM");
  });

  test("returns success and terminates all children on SIGTERM", async () => {
    const proxy = child("proxy");
    const dashboard = child("dashboard");
    const stop = shutdown();
    const result = supervise([proxy.process, dashboard.process], stop.signal, 10);

    stop.terminate();

    await expect(result).resolves.toBe(0);
    expect(proxy.signals).toContain("SIGTERM");
    expect(dashboard.signals).toContain("SIGTERM");
  });

  test("escalates a stuck child to SIGKILL", async () => {
    const proxy = child("proxy");
    const dashboard = child("dashboard", false);
    const stop = shutdown();
    const result = supervise([proxy.process, dashboard.process], stop.signal, 1);

    proxy.finish(2);

    await expect(result).resolves.toBe(2);
    expect(dashboard.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("resolves AOT and legacy container service commands", () => {
    const aot = resolveContainerServices("/app", true, "/app/raven");
    expect(aot).toEqual([
      {
        name: "proxy",
        cwd: "/app",
        command: ["/app/raven", "--proxy"],
        env: { RAVEN_WEB: "0" },
      },
      {
        name: "dashboard",
        cwd: "/app/dashboard/packages/dashboard",
        command: ["/usr/local/bin/node", "/app/dashboard/packages/dashboard/server.js"],
        env: { HOSTNAME: "0.0.0.0", PORT: "7023" },
      },
    ]);

    const legacy = resolveContainerServices("/app", false);
    expect(legacy[0]).toEqual({
      name: "proxy",
      cwd: "/app/packages/proxy",
      command: ["/usr/local/bin/bun", "--smol", "run", "src/index.ts"],
      env: { RAVEN_WEB: "0" },
    });
    expect(legacy[1]?.command.slice(0, 3)).toEqual([
      "/usr/local/bin/node",
      "/app/packages/dashboard/node_modules/next/dist/bin/next",
      "start",
    ]);

    // RAVEN_WEB=0 omits dashboard service and probes proxy health only
    expect(isContainerWebEnabled({})).toBe(true);
    expect(isContainerWebEnabled({ RAVEN_WEB: "1" })).toBe(true);
    expect(isContainerWebEnabled({ RAVEN_WEB: "0" })).toBe(false);
    expect(isContainerWebEnabled({ RAVEN_WEB: "false" })).toBe(false);
    expect(resolveHealthcheckUrls({ RAVEN_WEB: "0" })).toEqual(["http://127.0.0.1:7024/health"]);
    expect(resolveHealthcheckUrls({ RAVEN_WEB: "1" })).toHaveLength(2);
    expect(resolveContainerServices("/app", true, "/app/raven", false).map((s) => s.name)).toEqual([
      "proxy",
    ]);
    expect(resolveContainerServices("/app", false, "/app/raven", false).map((s) => s.name)).toEqual(
      ["proxy"],
    );
  });

  test("runHealthcheck returns 0 when all probes succeed and 1 on failure", async () => {
    await expect(
      runHealthcheck(
        ["http://127.0.0.1:7024/health", "http://127.0.0.1:7023/api/auth/config"],
        async () => ({
          ok: true,
        }),
      ),
    ).resolves.toBe(0);

    await expect(
      runHealthcheck(
        ["http://127.0.0.1:7024/health", "http://127.0.0.1:7023/api/auth/config"],
        async (url) => ({
          ok: url.includes("7024"),
        }),
      ),
    ).resolves.toBe(1);

    await expect(
      runHealthcheck(["http://127.0.0.1:7024/health"], async () => {
        throw new Error("ECONNREFUSED");
      }),
    ).resolves.toBe(1);
  });
});
