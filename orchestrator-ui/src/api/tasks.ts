import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { StatusMove, Task } from '../protocol/entities';
import type { OperationId, TaskId } from '../protocol/ids';
import { useApi } from './ApiProvider';
import { SLOW_CALL_TIMEOUT_MS, type ApiClient } from './http';
import { keys } from './keys';
import { listQuery } from './listSource';
import { useStartOperation, type OperationStarted } from './operations';
import type { InferredTask, TaskCreate, TaskEdit, TaskRow } from './types';

export interface TasksBody {
  tasks: TaskRow[];
  version: string | null;
}

/** The tasks list: its key, its route and its row field. */
export const tasksList = { queryKey: keys.tasks.list(), path: '/api/tasks', field: 'tasks' };

/** The options of the tasks list. */
export const tasksQuery = (api: ApiClient) => listQuery<TasksBody>(tasksList, api);

/** Every task in every project, as slim rows. The views filter in memory. */
export function useTasks() {
  const api = useApi();
  return useQuery(tasksQuery(api));
}

/** A task's detail: the task, plus its prose with each attachment ref made fetchable. */
type TaskDetail = Task & { displayContent: string };

/** One task with its prose. The wire id is `<project>/<notebookId>`, two path segments. */
export function useTask(taskId: TaskId | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.tasks.detail(taskId ?? ''),
    queryFn: ({ signal }) => api.get<TaskDetail>(`/api/tasks/${taskId}`, { signal }),
    enabled: taskId !== null,
  });
}

function invalidateTask(queryClient: ReturnType<typeof useQueryClient>, taskId: TaskId) {
  void queryClient.invalidateQueries({ queryKey: keys.tasks.list() });
  void queryClient.invalidateQueries({ queryKey: keys.tasks.detail(taskId) });
}

/** Start an agent on a task. The reply follows the host's start, so it can take a while. */
export function useLaunch() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    // Resolves when the server takes the launch: the board and the console
    // carry the operation from there.
    // `host` names a **Remote host**; none launches on the server's own host.
    // `newSession` starts a **New session** in place of a resume.
    mutationFn: (vars: { taskId: TaskId; model?: string; host?: string; newSession?: boolean }) =>
      api.post<OperationStarted>(`/api/tasks/${vars.taskId}/launch`, {
        ...(vars.model ? { model: vars.model } : {}),
        ...(vars.host ? { host: vars.host } : {}),
        ...(vars.newSession ? { newSession: true } : {}),
      }),
    onSuccess: (_result, vars) => {
      invalidateTask(queryClient, vars.taskId);
      void queryClient.invalidateQueries({ queryKey: keys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: keys.desk() });
    },
  });
}

export function useSetStatus() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { taskId: TaskId; status: StatusMove }) =>
      api.post(`/api/tasks/${vars.taskId}/status`, { status: vars.status }),
    onSuccess: (_result, vars) => invalidateTask(queryClient, vars.taskId),
  });
}

/**
 * Write the given fields of a task; an omitted field is left as-is.
 *
 * `comms` is here and not on `TaskEdit`: a task's comms are linked from the
 * comm, never drafted with the task's other fields. Every list replaces the
 * task's own, and the comms on both sides re-derive their tasks.
 */
export function useUpdateTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { taskId: TaskId; fields: TaskEdit & { comms?: string[] } }) =>
      api.patch(`/api/tasks/${vars.taskId}`, vars.fields),
    onSuccess: (_result, vars) => {
      invalidateTask(queryClient, vars.taskId);
      if (vars.fields.comms) void queryClient.invalidateQueries({ queryKey: keys.comms.all() });
    },
  });
}

/**
 * Remove a task from the notebook.
 *
 * The desk is invalidated too: the server prunes a deleted task's `task:`
 * entry, so the desk this client holds is stale until it reads again.
 */
export function useDeleteTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { taskId: TaskId }) => api.delete(`/api/tasks/${vars.taskId}`),
    onSuccess: (_result, vars) => {
      void queryClient.invalidateQueries({ queryKey: keys.tasks.list() });
      // Dropped, not invalidated: an invalidated entry refetches, and a read
      // of a task that is gone is a 404.
      queryClient.removeQueries({ queryKey: keys.tasks.detail(vars.taskId) });
      void queryClient.invalidateQueries({ queryKey: keys.desk() });
    },
  });
}

/**
 * Name a task from its prose. Slow enough to need the long timeout, and it
 * writes nothing, so nothing is invalidated.
 */
export function useInferTask() {
  const api = useApi();
  return useMutation({
    mutationFn: (vars: { project: string; draft: string }) =>
      api.post<InferredTask>('/api/tasks/infer', vars, { timeoutMs: SLOW_CALL_TIMEOUT_MS }),
  });
}

/**
 * Write a new task, and start it too when `launch` is set. A launch may open
 * a worktree first, so this takes the long timeout either way.
 */
export function useCreateTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    // The task is written before the reply. Naming and a launch run on as an
    // operation, whose id the reply carries when there is one.
    mutationFn: (vars: TaskCreate) =>
      api.post<{ taskId: TaskId; operationId?: OperationId }>('/api/tasks', vars),
    onSuccess: (_result, vars) => {
      // The task is new, so there is no detail entry to invalidate — only the
      // list it joins and the desk it is filed on, both ways of saving it.
      void queryClient.invalidateQueries({ queryKey: keys.tasks.list() });
      void queryClient.invalidateQueries({ queryKey: keys.desk() });
      if (!vars.launch) return;
      // The launched agent can be waiting on something already, as a launch's can.
      void queryClient.invalidateQueries({ queryKey: keys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: keys.attention() });
    },
  });
}

const mergeRequestUrl = (taskId: TaskId, action: string) =>
  `/api/tasks/${taskId}/merge-request/${action}`;

/** Merge a task's `passed` **Merge request**, pinned to the SHA the user saw, as an operation. */
export function useMergeMergeRequest() {
  return useStartOperation((api, vars: { taskId: TaskId; sha: string }) =>
    api.post<OperationStarted>(mergeRequestUrl(vars.taskId, 'merge'), { sha: vars.sha }),
  );
}

/** Ask the task's agent to rebase its `stale` Merge request and submit again. */
export function useRebaseMergeRequest() {
  const api = useApi();
  return useMutation({
    mutationFn: (vars: { taskId: TaskId }) => api.post(mergeRequestUrl(vars.taskId, 'rebase')),
  });
}

/** Queue a new Queue build of the task's `failed` Merge request, at the same SHA. */
export function useRetryMergeRequest() {
  const api = useApi();
  return useMutation({
    mutationFn: (vars: { taskId: TaskId }) => api.post(mergeRequestUrl(vars.taskId, 'retry')),
  });
}
