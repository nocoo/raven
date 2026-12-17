import { createCliRenderer } from "@opentui/core";
import { createElement, createRoot } from "@opentui/react";
import type { TuiDataSource } from "./model/types.ts";
import { App } from "./view/App.tsx";
import { THEME } from "./viewmodel/theme.ts";

export type {
  AnalyticsQuery,
  ApiKeyCreated,
  ApiKeyPublic,
  BreakdownEntry,
  ConnectionInfo,
  CopilotModel,
  CopilotUser,
  HostSnapshot,
  IPLocation,
  IPPolicy,
  LiveInfo,
  LogEvent,
  LogLevel,
  PercentilesResult,
  QueryResult,
  RequestRow,
  RequestsQuery,
  SentinelStatus,
  SettingsData,
  Socks5Data,
  Socks5TestPayload,
  Socks5TestResult,
  Socks5UpdatePayload,
  SummaryResult,
  TimeseriesBucket,
  TuiDataSource,
} from "./model/types.ts";
export { createHttpTuiSource } from "./model/http-source.ts";

export interface StartRavenTuiOptions {
  source: TuiDataSource;
  onQuit: () => void | Promise<void>;
}

export async function startRavenTui(opts: StartRavenTuiOptions): Promise<() => void> {
  const renderer = await createCliRenderer({
    screenMode: "alternate-screen",
    useMouse: true,
    enableMouseMovement: false,
    targetFps: 10,
    maxFps: 15,
    gatherStats: false,
    exitOnCtrlC: false,
    clearOnShutdown: true,
    backgroundColor: THEME.bg,
  });

  const root = createRoot(renderer);
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      root.unmount();
    } catch {
      // Already unmounted
    }
    try {
      renderer.destroy();
    } catch {
      // Already destroyed
    }
  };

  const handleQuit = async () => {
    stop();
    await opts.onQuit();
  };

  root.render(createElement(App, { source: opts.source, onQuit: handleQuit }));
  await renderer.start();

  return stop;
}
