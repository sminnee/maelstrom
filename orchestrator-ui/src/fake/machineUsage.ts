import type { MachineUsage, UsageRow } from '../protocol/entities';

const MIB = 1024 ** 2;

const row = (
  kind: UsageRow['kind'],
  label: string,
  cpuPercent: number,
  mib: number,
  rest: Partial<UsageRow> = {},
): UsageRow => ({
  id: `${kind}:${label}`,
  kind,
  label,
  cpuPercent,
  rssBytes: mib * MIB,
  processes: 1,
  parts: [],
  top: [{ pid: 4000 + mib, name: label, cpuPercent, rssBytes: mib * MIB }],
  ...rest,
});

/** A machine near its limit, with twelve rows: two more than the list first shows. */
export function seedMachineUsage(): MachineUsage {
  return {
    at: '2026-09-02T09:00:00.000Z',
    cpuCount: 8,
    memoryUsedBytes: 24 * 1024 * MIB,
    memoryTotalBytes: 32 * 1024 * MIB,
    load: 6.5,
    unattributedCpuPercent: 40,
    rows: [
      row('worktree', 'northwind/alpha', 210, 6144, {
        processes: 41,
        parts: [
          { kind: 'services', label: 'Dev services', cpuPercent: 140, rssBytes: 4608 * MIB },
          { kind: 'agent', label: 'Agent a3f8c2d1', cpuPercent: 20, rssBytes: 1024 * MIB },
          { kind: 'gate', label: 'Gate job 41', cpuPercent: 50, rssBytes: 512 * MIB },
        ],
        top: [
          { pid: 4101, name: 'node vite.js', cpuPercent: 90, rssBytes: 2048 * MIB },
          { pid: 4102, name: 'python uvicorn', cpuPercent: 50, rssBytes: 1536 * MIB },
          { pid: 4103, name: 'claude', cpuPercent: 10, rssBytes: 640 * MIB },
        ],
      }),
      row('worktree', 'northwind/bravo', 20, 1126),
      row('outside', 'chrome', 10, 900),
      row('project', 'northwind shared', 8, 800),
      row('left-behind', 'chrome', 0, 600),
      row('worktree', 'maelstrom/alpha', 6, 560),
      row('worktree', 'maelstrom/bravo', 4, 420),
      row('agent', 'Agent f8f4b232', 2, 330),
      row('maelstrom', 'Maelstrom', 20, 300),
      row('codex', 'Codex', 0, 180),
      row('outside', 'dockerd', 0, 90),
      row('outside', 'systemd', 0, 20),
    ],
  };
}
