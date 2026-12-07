import { useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../api/ApiProvider';
import { useAuthStatus, useSignOut } from '../api/auth';
import { useClient } from '../api/client';
import { useHost } from '../api/host';
import {
  awaitingJob,
  jobStalled,
  systemQuery,
  useStartedJobs,
  useSystem,
  type SystemBody,
} from '../api/system';
import { useWorld } from '../api/useWorld';
import { useAbout, useAddProjectDialog } from '../nav/useOverlays';
import { tildePath } from '../protocol/paths';
import { isLive } from '../selectors/graph';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Dialog, DialogFooter } from '../ui/Dialog';
import { IconButton } from '../ui/IconButton';
import { Mark } from '../ui/Mark';
import { SegmentedControl } from '../ui/SegmentedControl';
import { OwnHostRow, RemoteHostRow, type HostFigure } from './HostRow';
import { NotificationsBlock } from './NotificationsBlock';
import { UpdateDock, UpdateState } from './UpdateRow';
import { commitWords, versionWords } from './versionWords';
import styles from './AboutBox.module.css';

/**
 * The **About box**: the version and its update, the hosts, the notifications, then the paths
 * and the passkey.
 * `shell/ProjectOverlays.tsx` decides when it opens itself.
 */
export function AboutBox() {
  const about = useAbout();
  const addProject = useAddProjectDialog();
  const { world } = useWorld();
  const jobs = useStartedJobs();
  const ownJob = jobs.started[''];
  const system = useSystem({ startedJob: ownJob });
  const host = useHost().data?.host;
  const auth = useAuthStatus();
  const signOut = useSignOut();
  const api = useApi();
  const [figure, setFigure] = useState<HostFigure>('memory');
  const remoteHosts = host?.remoteHosts ?? [];
  // The dock offers each online remote host that can update. Its read shares the host row's
  // query, so the two read once.
  const online = remoteHosts.filter((h) => h.online).map((h) => h.name);
  const remoteSystems = useQueries({ queries: online.map((name) => systemQuery(api, name)) });
  const remoteInfo = new Map(online.map((name, i) => [name, remoteSystems[i]?.data]));
  const remotes = online.filter((name) => remoteInfo.get(name)?.canUpdate === true);
  const firstProject = Object.keys(world.projects).length === 0;
  const info = system.data;
  const ownName = host?.name ?? '';
  // A subagent stops and resumes with its parent: count the top-level agents.
  // An agent is a remote host's when its host is one; else it is this server's.
  const remoteNames = new Set(remoteHosts.map((h) => h.name));
  const liveAgents = (hosts: string[]) =>
    Object.values(world.agents).filter(
      (a) => !a.parent && isLive(a) && hosts.includes(remoteNames.has(a.host) ? a.host : ''),
    ).length;
  const passkey = auth.data?.state === 'signed_in' ? auth.data.label : null;

  const addButton = (
    <AppButton
      variant={firstProject ? 'ink' : 'ghost'}
      icon={actionIcon('new')}
      onClick={() => {
        about.dismiss();
        addProject.open();
      }}
    >
      {firstProject ? 'Add your first project' : 'Add project'}
    </AppButton>
  );
  const signOutButton = passkey !== null && (
    <AppButton variant="quiet" onClick={() => signOut.mutateAsync()}>
      Sign out
    </AppButton>
  );

  return (
    <Dialog label="About maelstrom" onClose={about.close} testId="about" className={styles.box}>
      <div className={styles.frame}>
        <header className={styles.head}>
          <Mark size={56} />
          <div>
            <h2 className={styles.name}>maelstrom</h2>
            <p className={styles.lede}>
              Runs coding agents in parallel, each in its own worktree of a project.
            </p>
          </div>
          <IconButton label="Close" icon="close" className={styles.close} onClick={about.close} />
        </header>
        <div className={styles.body}>
          {/* A failed read keeps the last good body: an update restarts the server. */}
          {system.isError && !info ? (
            <p className={`${styles.block} ${styles.faint}`} role="alert">
              Could not read the install: {system.error.message}
            </p>
          ) : (
            <section className={styles.block} aria-label="Version">
              <span className="eyebrow">Version</span>
              <div className={styles.versionLine} data-testid="about-version">
                <b>{info ? versionWords(info.version) : '…'}</b>
                {info?.version && (
                  <span className={styles.release}>{commitWords(info.version)}</span>
                )}
                {info && (
                  <UpdateState
                    info={info}
                    awaiting={awaitingJob(info, ownJob)}
                    stalled={jobStalled(info, ownJob)}
                    startedHere={ownJob !== undefined}
                  />
                )}
              </div>
            </section>
          )}
          <section className={styles.block} aria-label="Hosts" data-testid="about-hosts">
            <div className={styles.blockHead}>
              <span className="eyebrow">Hosts</span>
              <SegmentedControl
                label="Host figure"
                size="small"
                items={[
                  { id: 'memory', label: 'Memory' },
                  { id: 'cpu', label: 'CPU' },
                ]}
                pressed={figure}
                onPress={setFigure}
              />
            </div>
            {host ? (
              <ul className={styles.hosts}>
                <OwnHostRow
                  name={ownName || 'this server'}
                  cmux={host.cmux}
                  ssh={host.ssh}
                  release={info ? versionWords(info.version) : '…'}
                  figure={figure}
                />
                {remoteHosts.map((remote) => (
                  <RemoteHostRow
                    key={remote.name}
                    remote={remote}
                    figure={figure}
                    startedJob={jobs.started[remote.name]}
                  />
                ))}
              </ul>
            ) : (
              '…'
            )}
            <BrowserLine own={ownName || 'this server'} />
          </section>
          <NotificationsBlock />
          <dl className={styles.facts}>
            <dt>Projects</dt>
            <dd className={styles.mono}>{info ? tildePath(info.projectsDir, info.home) : '…'}</dd>
            <dt>Config</dt>
            <dd className={styles.mono}>{info ? tildePath(info.configDir, info.home) : '…'}</dd>
            <dt>Skills</dt>
            <dd>{info ? <Skills info={info} /> : '…'}</dd>
            <dt>Practices</dt>
            <dd data-testid="about-practices">{info ? <Practices info={info} /> : '…'}</dd>
            <dt>Agent host</dt>
            <dd data-testid="about-agent-host">
              {host?.reachable === undefined ? '…' : host.reachable ? 'Reachable' : 'Not reachable'}
            </dd>
            {passkey !== null && (
              <>
                <dt>Passkey</dt>
                <dd>{passkey}</dd>
              </>
            )}
          </dl>
        </div>
        {info ? (
          <UpdateDock
            info={info}
            ownName={ownName}
            remotes={remotes}
            liveAgents={liveAgents}
            onStarted={(hosts) => {
              for (const name of hosts) {
                const at = name ? remoteInfo.get(name) : info;
                if (at) jobs.markStarted(name, at);
              }
            }}
            ink={!firstProject}
            aside={signOutButton}
          >
            {addButton}
          </UpdateDock>
        ) : (
          <DialogFooter aside={signOutButton}>{addButton}</DialogFooter>
        )}
      </div>
    </Dialog>
  );
}

/** The host this browser is on, which decides whether the cmux links show at all. */
function BrowserLine({ own }: { own: string }) {
  const client = useClient().data;
  if (!client) return null;
  const words = client.local
    ? `This browser is on ${own}`
    : client.host
      ? `This browser is on ${client.host}`
      : 'This browser is on no known host, so no cmux links show';
  return <p className={styles.browser}>{words}</p>;
}

function Skills({ info }: { info: SystemBody }) {
  const dir = <span className={styles.mono}>{tildePath(info.skillsDir, info.home)}</span>;
  if (info.skills.length === 0) return <>None in {dir}.</>;
  return (
    <>
      <span className={styles.mono}>{info.skills.join(', ')}</span>
      <span className={styles.faint}> in </span>
      {dir}
    </>
  );
}

/** The optional `minnstack` plugin: installed, or the command that installs it. */
function Practices({ info }: { info: SystemBody }) {
  if (info.practices) return <span className={styles.mono}>minnstack</span>;
  return (
    <>
      Not installed. Run{' '}
      <span className={styles.mono}>claude plugin install minnstack@maelstrom --scope user</span>.
    </>
  );
}
