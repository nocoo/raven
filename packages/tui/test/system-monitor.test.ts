import { describe, expect, it } from "bun:test";
import { SystemMonitor, type CpuSample, type OsProvider } from "../src/model/system-monitor.ts";

function makeCpus(busy: number, idle: number, model = "Apple M4"): CpuSample[] {
  return [
    { times: { user: busy, nice: 0, sys: 0, idle, irq: 0 }, model },
    { times: { user: busy / 2, nice: 0, sys: busy / 2, idle, irq: 0 }, model },
  ];
}

describe("SystemMonitor", () => {
  it("computes CPU deltas, rolling history, memory, and normalized chip name", () => {
    let ticks = makeCpus(50, 50, "Intel(R) Core(TM) i9 CPU @ 2.4GHz");
    const provider: OsProvider = {
      cpus: () => ticks,
      loadavg: () => [1.5, 1.25, 1.0],
      totalmem: () => 16 * 1024 * 1024 * 1024,
      freemem: () => 6 * 1024 * 1024 * 1024,
    };

    const monitor = new SystemMonitor(provider);
    const first = monitor.sample();
    expect(first.chip).toBe("Intel Core i9 2.4GHz");
    expect(first.coresTotal).toBe(2);
    expect(first.memTotalGb).toBe(16);
    expect(first.memUsedGb).toBe(10);
    expect(first.cpuPct).toBe(50);
    expect(first.cpuHistory).toHaveLength(19);

    // Advance by +20 busy, +80 idle -> 20% CPU delta
    ticks = makeCpus(70, 130, "Apple M4");
    const second = monitor.sample();
    expect(second.cpuPct).toBe(20);
    expect(second.cores).toEqual([20, 20]);

    // Zero delta ticks -> 0%
    const third = monitor.sample();
    expect(third.cpuPct).toBe(0);

    // Push > 19 samples to verify sliding window caps at 19
    for (let i = 0; i < 20; i++) {
      ticks = makeCpus(70 + (i + 1) * 10, 130 + (i + 1) * 90);
      const snap = monitor.sample();
      expect(snap.cpuHistory).toHaveLength(19);
    }

    // Empty CPU list & undefined model edge case
    const emptyMon = new SystemMonitor({
      cpus: () => [],
      loadavg: () => [],
      totalmem: () => 1024,
      freemem: () => 2048,
    });
    const emptySnap = emptyMon.sample();
    expect(emptySnap.chip).toBe("Host CPU");
    expect(emptySnap.cpuPct).toBe(0);
    expect(emptySnap.memUsedGb).toBe(0);
  });
});
