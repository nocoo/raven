import { startRavenTui } from "./index.ts";
import { getDefaultEnvCandidates, resolveEnvWithFallback } from "./model/env-fallback.ts";
import { createHttpTuiSource } from "./model/http-source.ts";
import { TUI_VERSION } from "./model/version.ts";

export interface CliOptions {
  help: boolean;
  url: string;
  key: string;
}

export function parseCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  let help = false;
  let url = env.RAVEN_PROXY_URL ?? `http://127.0.0.1:${env.RAVEN_PORT ?? "7024"}`;
  let key = env.RAVEN_INTERNAL_KEY ?? "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--url" && argv[i + 1]) {
      url = argv[++i] ?? url;
    } else if (arg?.startsWith("--url=")) {
      url = arg.slice(6);
    } else if (arg === "--key" && argv[i + 1]) {
      key = argv[++i] ?? key;
    } else if (arg?.startsWith("--key=")) {
      key = arg.slice(6);
    }
  }

  return { help, url, key };
}

async function main(): Promise<void> {
  const env = resolveEnvWithFallback(process.env, getDefaultEnvCandidates(import.meta.dir));
  const opts = parseCliArgs(process.argv.slice(2), env);
  if (opts.help) {
    console.log(
      [
        "Usage: bun run tui [-- --url <proxy-url>] [--key <internal-key>]",
        "",
        `Raven TOP TUI v${TUI_VERSION} — attaches interactively to a running Raven proxy.`,
        "",
        "Options:",
        "  --url <url>    Proxy base URL (default: $RAVEN_PROXY_URL or http://127.0.0.1:7024)",
        "  --key <key>    Internal management key (default: $RAVEN_INTERNAL_KEY)",
        "  -h, --help     Show this help message",
      ].join("\n"),
    );
    return;
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    console.error("raven tui requires an interactive TTY terminal.");
    process.exit(1);
  }

  if (!opts.key) {
    console.error("RAVEN_INTERNAL_KEY (or --key <internal-key>) is required to attach to proxy.");
    process.exit(1);
  }

  const source = createHttpTuiSource({
    baseUrl: opts.url,
    internalKey: opts.key,
  });

  const stop = await startRavenTui({
    source,
    onQuit: () => process.exit(0),
  });

  process.on("SIGINT", () => {
    stop();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    stop();
    process.exit(0);
  });
}

if (import.meta.main) {
  await main();
}
