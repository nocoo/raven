export interface ClipboardDeps {
  isTTY?: boolean;
  writeStdout?: (chunk: string) => void;
  platform?: NodeJS.Platform;
  which?: (bin: string) => string | null;
  spawnPipe?: (cmd: string[], text: string) => boolean;
}

function defaultSpawnPipe(cmd: string[], text: string): boolean {
  try {
    const proc = Bun.spawnSync(cmd, {
      stdin: Buffer.from(text, "utf8"),
      stdout: "ignore",
      stderr: "ignore",
    });
    return proc.exitCode === 0;
  } catch {
    return false;
  }
}

export function copyToClipboard(text: string, deps: ClipboardDeps = {}): boolean {
  const isTTY = deps.isTTY ?? Boolean(process.stdout.isTTY);
  const writeStdout = deps.writeStdout ?? ((s: string) => process.stdout.write(s));
  const platform = deps.platform ?? process.platform;
  const which = deps.which ?? ((bin: string) => Bun.which(bin));
  const spawnPipe = deps.spawnPipe ?? defaultSpawnPipe;

  let ok = false;
  if (isTTY) {
    const encoded = Buffer.from(text, "utf8").toString("base64");
    writeStdout(`\x1b]52;c;${encoded}\x07`);
    ok = true;
  }

  const candidates: string[][] =
    platform === "darwin"
      ? [["pbcopy"]]
      : [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]];

  for (const cmd of candidates) {
    const bin = cmd[0];
    const resolved = bin ? which(bin) : null;
    if (resolved) {
      if (spawnPipe([resolved, ...cmd.slice(1)], text)) ok = true;
      break;
    }
  }

  return ok;
}
