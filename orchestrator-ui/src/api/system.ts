import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useApi } from './ApiProvider';
import { hostPrefix } from './hosts';
import { keys } from './keys';

/** The release that runs. */
export interface SystemVersion {
  tag: string;
  commit: string;
  dirty: boolean;
}

/**
 * The record of the last **Update job**. `interrupted` is a `running` job
 * whose process is gone: a reboot or a kill stopped it.
 */
export interface UpdateRecord {
  state: 'running' | 'succeeded' | 'failed' | 'interrupted';
  pid: number;
  startedAt: string;
  finishedAt: string | null;
  fromTag: string | null;
  toTag: string | null;
  exitCode: number | null;
  /** The job's log on the host. */
  log: string;
}

/** What the server knows of its install, for the **About box**. */
export interface SystemBody {
  /** `null` for a run from a checkout, with no release installed. */
  version: SystemVersion | null;
  /** The user's home directory, so a path can read `~/…`. */
  home: string;
  configDir: string;
  projectsDir: string;
  /** The core plugin's `skills/` dir: the skills each launched agent loads. */
  skillsDir: string;
  /** The skills in `skillsDir`, by name. */
  skills: string[];
  /** Whether Claude Code has the optional `minnstack` plugin installed. */
  practices: boolean;
  /** The last **Update job**, or `null` when none ran. */
  update: UpdateRecord | null;
  /** Where `mael self update` installs from: `stable` or `main`. */
  updateChannel: string;
  /** False on a development build. See `can_update` in `system_info.py`. */
  canUpdate: boolean;
}

/** How often the dialog reads the install while an **Update job** runs. */
export const UPDATE_POLL_MS = 2000;

/**
 * The install's paths, skills and release. Not part of the world: no notice names it.
 *
 * While an **Update job** runs, or one was started and its record has not yet
 * replaced the one that was there before, it reads again every
 * {@link UPDATE_POLL_MS}. The orchestrator restarts in the job, so some reads
 * fail; the last good body stays.
 */
export function useSystem({ host, startedJob }: { host?: string; startedJob?: StartedJob } = {}) {
  const api = useApi();
  return useQuery({
    ...systemQuery(api, host),
    refetchInterval: (query) =>
      awaitingJob(query.state.data, startedJob) || query.state.data?.update?.state === 'running'
        ? UPDATE_POLL_MS
        : false,
  });
}

/**
 * The read of one install: this server's with no `host`, else the named
 * **Remote host**'s, through the parent's `/api/hosts/{name}` routes.
 */
export function systemQuery(api: ReturnType<typeof useApi>, host?: string) {
  return {
    queryKey: keys.system(host),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.get<SystemBody>(`${hostPrefix(host)}/system`, { signal }),
  };
}

/**
 * The jobs this client started, by host (`''` is this server): pass a host's
 * entry to {@link useSystem} as its `startedJob`. Set one with `markStarted`
 * when the server accepts the job. Past {@link JOB_START_MS} with no record of
 * its own, a job is `stalled`.
 */
export function useStartedJobs() {
  const [started, setStarted] = useState<Record<string, StartedJob>>({});
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);
  const markStarted = (host: string, info: SystemBody) => {
    const job: StartedJob = { after: info.update?.startedAt ?? null };
    setStarted((jobs) => ({ ...jobs, [host]: job }));
    clearTimeout(timers.current.get(host));
    timers.current.set(
      host,
      setTimeout(
        () =>
          setStarted((jobs) =>
            jobs[host] === job ? { ...jobs, [host]: { ...job, stalled: true } } : jobs,
          ),
        JOB_START_MS,
      ),
    );
  };
  return { started, markStarted };
}

/**
 * How long a started job may take to write its record. Past it, the job did
 * not start: it failed before its first write, or another update held the lock.
 */
export const JOB_START_MS = 60_000;

/**
 * A job this client started: `after` is the `startedAt` of the record it
 * replaces. `stalled` is set once {@link JOB_START_MS} has passed.
 */
export interface StartedJob {
  after: string | null;
  stalled?: boolean;
}

/** Whether the job `started` has not yet written its own record. */
export function awaitingJob(info: SystemBody | undefined, started: StartedJob | undefined) {
  return (
    started !== undefined && !started.stalled && (info?.update?.startedAt ?? null) === started.after
  );
}

/** Whether the job `started` never wrote its record. */
export function jobStalled(info: SystemBody | undefined, started: StartedJob | undefined) {
  return started?.stalled === true && (info?.update?.startedAt ?? null) === started.after;
}

/**
 * Start an **Update job** on each host `mutate(hosts)` names, in turn; `''` is
 * this server. A host that refuses stops the rest. The server answers once
 * the OS supervisor has the job.
 */
export function useStartUpdate() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (hosts: string[]) => {
      for (const host of hosts) {
        try {
          await api.post<Record<string, never>>(`${hostPrefix(host)}/self/update`, {});
        } catch (err) {
          // A remote host's refusal does not name the host: say whose it is.
          if (!host || !(err instanceof Error)) throw err;
          throw new Error(`${host}: ${err.message}`, { cause: err });
        }
        void queryClient.invalidateQueries({ queryKey: keys.system(host), exact: true });
      }
    },
  });
}
