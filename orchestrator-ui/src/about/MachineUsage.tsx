import { useState } from 'react';
import { useMachineUsage } from '../api/machineUsage';
import { bytes } from '../protocol/bytes';
import type { MachineUsage as Usage, UsageRow } from '../protocol/entities';
import { AppButton } from '../ui/AppButton';
import { Icon } from '../ui/Icon';
import styles from './MachineUsage.module.css';

/** How many rows show before Show all. */
const FIRST_ROWS = 10;

/** The words before a row's label, for a kind its label does not say. */
const KIND_WORDS: Partial<Record<UsageRow['kind'], string>> = {
  'left-behind': 'Left behind: ',
  outside: 'Outside: ',
};

/** A host's **Machine usage**: its totals, then its rows. `host` names a remote host. */
export function MachineUsage({ host }: { host?: string }) {
  const { data, isPending } = useMachineUsage(host);
  const [all, setAll] = useState(false);
  if (isPending) return <p className={styles.quiet}>…</p>;
  const usage = data?.usage;
  // A host of an older release has no such route, so its read fails.
  if (!usage) return <p className={styles.quiet}>This host gives no machine usage.</p>;
  const shown = all ? usage.rows : usage.rows.slice(0, FIRST_ROWS);
  return (
    <div className={styles.usage} data-testid="machine-usage">
      <p className={styles.quiet}>{totals(usage)}</p>
      <ul className={styles.rows}>
        {shown.map((row) => (
          <Row key={row.id} row={row} />
        ))}
      </ul>
      {usage.unattributedCpuPercent !== null && (
        <p className={`${styles.figures} ${styles.quiet}`}>
          <span>Not attributed</span>
          <span>{cores(usage.unattributedCpuPercent)}</span>
          <span />
        </p>
      )}
      {usage.rows.length > FIRST_ROWS && (
        <div>
          <AppButton size="small" variant="quiet" onClick={() => setAll(!all)}>
            {all ? `Show the largest ${FIRST_ROWS}` : `Show all ${usage.rows.length}`}
          </AppButton>
        </div>
      )}
    </div>
  );
}

/** One row, which opens to its parts and its largest processes. */
function Row({ row }: { row: UsageRow }) {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="usage-row">
      <button
        type="button"
        className={`bareButton ${styles.head}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevron" size={14} className={styles.mark} />
        <Figures label={`${KIND_WORDS[row.kind] ?? ''}${row.label}`} of={row} />
      </button>
      {open && (
        <div className={styles.detail}>
          {row.parts.length > 0 && (
            <ul className={styles.rows} aria-label={`Parts of ${row.label}`}>
              {row.parts.map((part) => (
                <li key={part.label}>
                  <Figures label={part.label} of={part} />
                </li>
              ))}
            </ul>
          )}
          <p className={styles.quiet}>
            {row.processes === 1 ? '1 process' : `Largest of ${row.processes} processes`}
          </p>
          <ul className={styles.rows} aria-label={`Processes of ${row.label}`}>
            {row.top.map((process) => (
              <li key={process.pid}>
                <Figures mono label={process.name} of={process} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function Figures({
  label,
  of,
  mono = false,
}: {
  label: string;
  of: { cpuPercent: number | null; rssBytes: number };
  mono?: boolean;
}) {
  return (
    <span className={styles.figures}>
      <span className={`truncate ${mono ? styles.mono : ''}`} title={label}>
        {label}
      </span>
      <span>{of.cpuPercent === null ? '–' : cores(of.cpuPercent)}</span>
      <span>{bytes(of.rssBytes)}</span>
    </span>
  );
}

/** `5.9 cores`: a per-core percent as a count of cores. */
const cores = (cpuPercent: number) => `${(cpuPercent / 100).toFixed(1)} cores`;

/** `CPU 61% · Memory 24G of 30G · Load 18 on 24 cores`. */
function totals(usage: Usage): string {
  // The server gives no figure on its first sample.
  const cpu =
    usage.unattributedCpuPercent === null
      ? null
      : usage.rows.reduce((sum, row) => sum + (row.cpuPercent ?? 0), usage.unattributedCpuPercent);
  return [
    cpu === null ? '' : `CPU ${Math.min(100, Math.round(cpu / usage.cpuCount))}%`,
    `Memory ${bytes(usage.memoryUsedBytes)} of ${bytes(usage.memoryTotalBytes)}`,
    `Load ${usage.load.toFixed(1)} on ${usage.cpuCount} cores`,
  ]
    .filter(Boolean)
    .join(' · ');
}
