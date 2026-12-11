import { useState, type ReactNode } from 'react';
import { awaitingJob, jobStalled, useSystem, type StartedJob } from '../api/system';
import { useMetricsStream } from '../live/useMetricsStream';
import { bytes } from '../protocol/bytes';
import type { MetricsSample, RemoteHostState } from '../protocol/entities';
import { clockTime } from '../protocol/time';
import { useAppStore } from '../store/store';
import { Icon } from '../ui/Icon';
import { useNow } from '../ui/useNow';
import { MachineUsage } from './MachineUsage';
import { Sparkline } from './Sparkline';
import { versionWords } from './versionWords';
import styles from './AboutBox.module.css';

/** The figure each host row draws: its memory in use, or its CPU load. */
export type HostFigure = 'memory' | 'cpu';

/** The span the line covers: the history the server keeps. */
const WINDOW_MS = 15 * 60_000;

/** This server's row in the About box. */
export function OwnHostRow({
  name,
  cmux,
  ssh,
  release,
  figure,
}: {
  name: string;
  cmux: boolean | null;
  ssh: boolean | null;
  release: string | null;
  figure: HostFigure;
}) {
  const startExpanded = useAppStore((s) => s.ui.aboutUsage);
  return (
    <Row
      name={name}
      words={['This server', ...facts(cmux, ssh)]}
      release={release}
      load={<Load name={name} figure={figure} />}
      usage={{}}
      startExpanded={startExpanded}
    />
  );
}

/**
 * One **Remote host**'s row. The parent reads its install and its metrics through the
 * `/api/hosts/{name}` routes. An offline host has its name and state only.
 */
export function RemoteHostRow({
  remote,
  figure,
  startedJob,
}: {
  remote: RemoteHostState;
  figure: HostFigure;
  /** The update job this page started on the host. */
  startedJob: StartedJob | undefined;
}) {
  const now = useNow();
  if (!remote.online)
    return <Row name={remote.name} words={['Remote host', offlineWords(remote, now)]} />;
  return <OnlineRow remote={remote} figure={figure} startedJob={startedJob} now={now} />;
}

function OnlineRow({
  remote,
  figure,
  startedJob,
  now,
}: {
  remote: RemoteHostState;
  figure: HostFigure;
  startedJob: StartedJob | undefined;
  now: number;
}) {
  const system = useSystem({ host: remote.name, startedJob });
  const info = system.data;
  const updating = awaitingJob(info, startedJob) || info?.update?.state === 'running';
  const state = updating
    ? 'Updating…'
    : jobStalled(info, startedJob)
      ? 'the update job did not start'
      : `online since ${clockTime(remote.since, now)}`;
  // A failed job on a remote host shows nowhere else: its log is on that host.
  const trouble = system.isError
    ? 'could not read its install'
    : !updating && info?.update?.state === 'failed'
      ? `the last update failed (exit ${info.update.exitCode})`
      : !updating && info?.update?.state === 'interrupted'
        ? 'the last update stopped before it ended'
        : '';
  return (
    <Row
      name={remote.name}
      words={['Remote host', state, trouble, ...facts(remote.cmux, remote.ssh)].filter(Boolean)}
      release={info ? versionWords(info.version) : system.isError ? '—' : '…'}
      load={<Load name={remote.name} host={remote.name} figure={figure} />}
      usage={{ host: remote.name }}
    />
  );
}

function Row({
  name,
  words,
  release = null,
  load,
  usage,
  startExpanded = false,
}: {
  name: string;
  words: string[];
  release?: string | null;
  load?: ReactNode;
  /** The row expands to this **Machine usage**. With no `host`, it is this server's. */
  usage?: { host?: string };
  startExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(startExpanded);
  return (
    <li className={styles.host} data-testid={`about-host-${name}`}>
      <div className={styles.hostName}>
        {usage ? (
          <button
            type="button"
            className={`bareButton ${styles.hostToggle}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <b>{name}</b>
            <Icon name="chevron" size={14} className={styles.hostMark} />
          </button>
        ) : (
          <b>{name}</b>
        )}
        <span>{words.join(' · ')}</span>
      </div>
      {release !== null && <span className={styles.release}>{release}</span>}
      {load}
      {usage && expanded && <MachineUsage host={usage.host} />}
    </li>
  );
}

/** The host's line over the window, and its figure now. `host` names a remote host. */
function Load({ name, host, figure }: { name: string; host?: string; figure: HostFigure }) {
  const samples = useMetricsStream({ host });
  const latest = samples?.at(-1);
  if (!samples || !latest)
    // The words take the row's free width, in place of the line and the figure.
    return <span className={styles.noSamples}>{samples ? 'No samples yet' : '…'}</span>;
  const end = Date.parse(latest.at);
  const share = (s: MetricsSample) =>
    figure === 'cpu' ? s.cpuPercent / 100 : s.memoryUsedBytes / (s.memoryTotalBytes || 1);
  const points = samples.map((s): [number, number] => [
    1 - (end - Date.parse(s.at)) / WINDOW_MS,
    share(s),
  ]);
  const what = figure === 'cpu' ? 'CPU' : 'Memory';
  return (
    <>
      <Sparkline points={points} label={`${name} ${what}, last 15 minutes`} />
      <span className={styles.figure}>
        {figure === 'cpu' ? `${Math.round(latest.cpuPercent)}%` : bytes(latest.memoryUsedBytes)}
      </span>
    </>
  );
}

function offlineWords(remote: RemoteHostState, now: number): string {
  if (!remote.reason) return 'connecting…';
  const since = clockTime(remote.since, now);
  return `${since ? `offline since ${since}` : 'offline'} — ${remote.reason}`;
}

/** The cmux and SSH words. A fact not yet read says nothing. */
function facts(cmux: boolean | null, ssh: boolean | null): string[] {
  return [
    cmux === null ? '' : cmux ? 'cmux' : 'no cmux',
    ssh === null ? '' : ssh ? 'SSH' : 'no SSH: set dev_host',
  ].filter(Boolean);
}
