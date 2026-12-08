import { useEffect, useRef } from 'react';
import { useGateJobs } from '../api/gateJobs';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { worktreeHost } from '../selectors/worktrees';
import { useAppStore } from '../store/store';
import type { GateJob, Worktree } from '../protocol/entities';
import { bytes } from '../protocol/bytes';
import { ago } from '../protocol/time';
import { Dialog, DialogHeader } from '../ui/Dialog';
import { useNow } from '../ui/useNow';
import styles from './GatesDialog.module.css';

/**
 * Whether a job is out of the queue. A stopping or orphaned job is too: it
 * holds a slot, or ran commands that still do.
 */
export const isRunning = (job: GateJob) => job.state !== 'queued';

/** The jobs out of the queue, oldest first, then the queue in its order. */
function splitGateJobs(jobs: GateJob[]): { running: GateJob[]; queued: GateJob[] } {
  const running = jobs.filter(isRunning).sort((a, b) => a.started.localeCompare(b.started));
  const queued = jobs
    .filter((job) => !isRunning(job))
    .sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
  return { running, queued };
}

/**
 * The gate jobs on the machine: what runs in tangier's slots, and what waits
 * for one. `markedJobId` is the job a gate
 * lozenge opened it on.
 */
function GatesDialog({
  jobs,
  markedJobId = null,
  onClose,
}: {
  jobs: GateJob[];
  markedJobId?: string | null;
  onClose: () => void;
}) {
  const { world } = useWorld();
  const now = useNow();
  const { running, queued } = splitGateJobs(jobs);
  const row = (job: GateJob) => (
    <JobRow
      key={job.id}
      job={job}
      marked={job.id === markedJobId}
      worktree={job.worktree ? world.worktrees[job.worktree] : undefined}
      where={
        job.state === 'queued'
          ? `queue ${job.queuePosition ?? '?'} of ${queued.length}`
          : `${job.state === 'running' ? 'started' : job.state}, ${ago(job.started, now)} ago`
      }
    />
  );
  return (
    <Dialog label="Gate jobs" onClose={onClose}>
      <DialogHeader title="Gate jobs" onClose={onClose} />
      <section className={styles.section} aria-labelledby="gates-running">
        <h3 id="gates-running" className={styles.heading}>
          Running
        </h3>
        {running.length ? (
          <ul className={styles.list}>{running.map(row)}</ul>
        ) : (
          <p className={styles.none}>No gate job runs.</p>
        )}
      </section>
      <section className={styles.section} aria-labelledby="gates-queued">
        <h3 id="gates-queued" className={styles.heading}>
          Queued
        </h3>
        {queued.length ? (
          <ul className={styles.list}>{queued.map(row)}</ul>
        ) : (
          <p className={styles.none}>No gate job waits.</p>
        )}
      </section>
    </Dialog>
  );
}

function JobRow({
  job,
  marked,
  worktree,
  where,
}: {
  job: GateJob;
  marked: boolean;
  worktree: Worktree | undefined;
  where: string;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const { idPrefix } = useOwnHost();
  useEffect(() => {
    if (marked) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [marked]);
  return (
    <li ref={ref} className={styles.job} aria-current={marked || undefined}>
      <div className={styles.line}>
        {/* Mono Means Literal: a path or a worktree name is an identifier. */}
        <span className={`${styles.where} truncate`} title={job.path}>
          {worktree ? gateWhere(worktree, idPrefix) : job.path}
        </span>
        <span className={styles.head} title={job.head}>
          {job.head.slice(0, 7)}
          {job.dirty && ' +dirty'}
        </span>
        <span className={styles.meta}>
          {where}
          {job.usage &&
            ` · cpu ${Math.round(job.usage.cpuPercent)}% · mem ${bytes(job.usage.rssBytes)}`}
        </span>
      </div>
      <div className={styles.gates}>
        {job.gates.map((gate) => (
          <span
            key={gate.name}
            className={styles.gate}
            data-state={gate.state}
            data-throb={gate.state === 'running' || undefined}
            title={gate.state}
          >
            {gate.name}
          </span>
        ))}
      </div>
    </li>
  );
}

/**
 * The one place the Gate jobs dialog draws. The chip and a gate lozenge open it
 * through the store. Each shell mounts it, because the narrow bar has no chip.
 */
export function GatesOverlay() {
  const jobs = useGateJobs().data?.gateJobs ?? [];
  const { open, jobId } = useAppStore((s) => s.ui.gates);
  const closeGates = useAppStore((s) => s.closeGates);
  if (!open) return null;
  return <GatesDialog jobs={jobs} markedJobId={jobId} onClose={closeGates} />;
}

/** Where a gate job runs: `project/nato`, then the host when it is another. */
function gateWhere(worktree: Worktree, idPrefix: string): string {
  const host = worktreeHost(worktree, idPrefix);
  return `${worktree.project}/${worktree.nato}${host ? ` on ${host}` : ''}`;
}
