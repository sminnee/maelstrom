import { useState, type ReactNode } from 'react';
import { useStartUpdate, type SystemBody } from '../api/system';
import { tildePath } from '../protocol/paths';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { DialogFooter } from '../ui/Dialog';
import { SplitButton, type SplitOption } from '../ui/SplitButton';
import styles from './AboutBox.module.css';

/**
 * This server's **Update job**, as the version block says it: the state on the right of the
 * version line, then the last job below it.
 *
 * `awaiting` is true from a started job until its record replaces the old one: the box polls
 * the install through that gap. `stalled` says the job never wrote its record. After a job this
 * page started installs a new release, the page still runs the old bundle, so the version line
 * offers a reload.
 */
export function UpdateState({
  info,
  awaiting,
  stalled,
  startedHere,
}: {
  info: SystemBody;
  awaiting: boolean;
  stalled: boolean;
  /** This page started the job, so it still runs the old UI bundle. */
  startedHere: boolean;
}) {
  const record = info.update;
  const updating = awaiting || record?.state === 'running';
  const log = record ? (
    <span className={styles.mono}>{tildePath(record.log, info.home)}</span>
  ) : null;
  return (
    <>
      <span className={styles.state}>
        {updating
          ? 'Updating…'
          : info.canUpdate
            ? `from the ${info.updateChannel} channel`
            : 'development build'}
      </span>
      <div className={styles.last} data-testid="about-update">
        {updating ? (
          <span>The orchestrator restarts during the update.{log && <> The log is {log}.</>}</span>
        ) : stalled ? (
          <span role="alert">
            The update job did not start. The log is{' '}
            <span className={styles.mono}>
              {tildePath(`${info.configDir}/logs/update.log`, info.home)}
            </span>
            .
          </span>
        ) : (
          record && <LastUpdate record={record} log={log} />
        )}
        {startedHere && record?.state === 'succeeded' && record.fromTag !== record.toTag && (
          <AppButton
            variant="ink"
            icon={actionIcon('refresh')}
            onClick={() => window.location.reload()}
          >
            Reload
          </AppButton>
        )}
      </div>
    </>
  );
}

/**
 * The About box's dock, with the Upgrade split button last. The button starts an **Update
 * job** on this server, and can start one on each host of `remotes` first: each host's job runs
 * before this server's, whose restart cuts the page's link. Each remote host can also update
 * alone, from the menu.
 *
 * The confirm takes the dock: the question on the left, Cancel and Upgrade on the right.
 */
export function UpdateDock({
  info,
  ownName,
  remotes,
  liveAgents,
  onStarted,
  ink,
  aside,
  children,
}: {
  info: SystemBody;
  /** This server's name, for the labels of the menu. */
  ownName: string;
  /** The online remote hosts that can update. */
  remotes: string[];
  /** The live top-level agents an update of `hosts` stops. `''` is this server. */
  liveAgents: (hosts: string[]) => number;
  /** The server accepted the jobs of `hosts`. */
  onStarted: (hosts: string[]) => void;
  /** Whether Upgrade is the dock's Ink action. */
  ink: boolean;
  aside: ReactNode;
  /** The dock's other actions, before Upgrade. */
  children: ReactNode;
}) {
  /** The hosts the confirm asks about, in the order their jobs start. `''` is this server. */
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const start = useStartUpdate();
  const own = ownName || 'this server';

  if (confirming) {
    const count = liveAgents(confirming);
    return (
      <DialogFooter
        aside={
          <span className={styles.question}>
            {restartWords(confirming, own)}{' '}
            {count === 1
              ? '1 live agent stops. It resumes after the restart.'
              : `${count} live agents stop. They resume after the restart.`}
          </span>
        }
      >
        <AppButton variant="quiet" onClick={() => setConfirming(null)}>
          Cancel
        </AppButton>
        <AppButton
          variant="ink"
          icon={actionIcon('update')}
          processingChildren="Starting…"
          errorChildren={(err) => (err instanceof Error ? err.message : 'Failed')}
          onClick={async () => {
            await start.mutateAsync(confirming);
            setConfirming(null);
            onStarted(confirming);
          }}
        >
          Upgrade
        </AppButton>
      </DialogFooter>
    );
  }

  const ask = (hosts: string[]) => async () => setConfirming(hosts);
  const options: SplitOption[] =
    remotes.length > 0
      ? [
          {
            label: `Upgrade ${[own, ...remotes].join(', ')}`,
            buttonLabel: 'Upgrade',
            isDefault: true,
            run: ask([...remotes, '']),
          },
          { label: `Upgrade ${own} only`, run: ask(['']) },
          ...remotes.map((host) => ({ label: `Upgrade ${host} only`, run: ask([host]) })),
        ]
      : [{ label: 'Upgrade', run: ask(['']) }];

  return (
    <DialogFooter aside={aside}>
      {children}
      <SplitButton
        variant={ink ? 'ink' : 'ghost'}
        options={options.map((o) => ({ ...o, icon: actionIcon('update') }))}
        menuLabel="More upgrade actions"
        disabled={!info.canUpdate}
      />
    </DialogFooter>
  );
}

/** What the confirm says the jobs of `hosts` restart. `''` is this server, named `own`. */
function restartWords(hosts: string[], own: string): string {
  const [only] = hosts;
  if (hosts.length === 1 && only === '')
    return 'The update restarts the orchestrator and the agent daemon.';
  if (hosts.length === 1) return `The update restarts ${only}'s orchestrator and agent daemon.`;
  const names = hosts.map((h) => h || own).join(', then ');
  return `The update restarts the orchestrator and the agent daemon on ${names}.`;
}

function LastUpdate({
  record,
  log,
}: {
  record: NonNullable<SystemBody['update']>;
  log: ReactNode;
}) {
  switch (record.state) {
    case 'succeeded':
      return (
        <span>
          {record.fromTag && record.fromTag === record.toTag
            ? `Already up to date (${record.toTag})`
            : `Updated to ${record.toTag ?? 'a new release'}`}
        </span>
      );
    case 'failed':
      return (
        <span role="alert">
          The last update failed (exit {record.exitCode}). The log is {log}.
        </span>
      );
    case 'interrupted':
      return <span role="alert">The last update stopped before it ended. The log is {log}.</span>;
    case 'running':
      return null;
  }
}
