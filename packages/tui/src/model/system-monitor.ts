import os from "node:os";
import type { HostSnapshot } from "./types.ts";

export interface CpuSample {
  times: {
    user: number;
    nice: number;
    sys: number;
    idle: number;
    irq: number;
  };
  model?: string;
}

export interface OsProvider {
  cpus(): CpuSample[];
  loadavg(): [number, number, number] | number[];
  totalmem(): number;
  freemem(): number;
}

const HISTORY_LEN = 19;
const GIB = 1024 * 1024 * 1024;

function sumCpuTicks(cpu: CpuSample): { total: number; active: number } {
  const { user, nice, sys, idle, irq } = cpu.times;
  const active = user + nice + sys + irq;
  const total = active + idle;
  return { total, active };
}

function normalizeChipName(rawModel: string | undefined): string {
  if (!rawModel) return "Host CPU";
  return (
    rawModel
      .replace(/\(R\)|\(TM\)|CPU|@/g, "")
      .replace(/\s+/g, " ")
      .trim() || "Host CPU"
  );
}

export class SystemMonitor {
  private prevTicks: Array<{ total: number; active: number }> | null = null;
  private history: number[] = [];
  private readonly osProvider: OsProvider;

  constructor(osProvider: OsProvider = os) {
    this.osProvider = osProvider;
  }

  sample(): HostSnapshot {
    const cpus = this.osProvider.cpus();
    const current = cpus.map(sumCpuTicks);
    const cores: number[] = [];

    if (this.prevTicks && this.prevTicks.length === current.length) {
      for (let i = 0; i < current.length; i++) {
        const prev = this.prevTicks[i];
        const curr = current[i];
        if (!prev || !curr) continue;
        const dTotal = curr.total - prev.total;
        const dActive = curr.active - prev.active;
        const pct =
          dTotal > 0 ? Math.max(0, Math.min(100, Math.round((dActive / dTotal) * 100))) : 0;
        cores.push(pct);
      }
    } else {
      for (const curr of current) {
        const pct =
          curr.total > 0
            ? Math.max(0, Math.min(100, Math.round((curr.active / curr.total) * 100)))
            : 0;
        cores.push(pct);
      }
    }

    this.prevTicks = current;

    const avgPct =
      cores.length > 0
        ? Number((cores.reduce((acc, v) => acc + v, 0) / cores.length).toFixed(1))
        : 0;

    this.history.push(avgPct);
    if (this.history.length > HISTORY_LEN) {
      this.history.shift();
    }

    const paddedHistory =
      this.history.length < HISTORY_LEN
        ? [...new Array<number>(HISTORY_LEN - this.history.length).fill(avgPct), ...this.history]
        : [...this.history];

    const totalMemBytes = this.osProvider.totalmem();
    const freeMemBytes = this.osProvider.freemem();
    const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
    const loads = this.osProvider.loadavg();

    return {
      chip: normalizeChipName(cpus[0]?.model),
      coresTotal: cpus.length,
      memUsedGb: Number((usedMemBytes / GIB).toFixed(1)),
      memTotalGb: Number((totalMemBytes / GIB).toFixed(1)),
      load1: Number((loads[0] ?? 0).toFixed(2)),
      load5: Number((loads[1] ?? 0).toFixed(2)),
      load15: Number((loads[2] ?? 0).toFixed(2)),
      cpuPct: avgPct,
      cpuHistory: paddedHistory,
      cores,
    };
  }
}
