import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Agent } from '../protocol/entities';
import type { AgentId, RequestId } from '../protocol/ids';
import type { PermissionRequestItem, PlanReviewItem, QuestionItem } from '../protocol/transcript';
import { useApi } from './ApiProvider';
import type { ApiClient } from './http';
import { keys } from './keys';
import { listQuery } from './listSource';
import { useStartOperation, type OperationStarted } from './operations';
import type { AgentStart } from './types';

export interface AgentsBody {
  agents: Agent[];
}

/** One item an agent waits on, as its detail carries it. */
export type PendingRequest = QuestionItem | PermissionRequestItem | PlanReviewItem;

export interface AgentDetail extends Agent {
  /** In the order the asks opened, matching `pendingRequestIds`. */
  pendingRequests: PendingRequest[];
}

/** The agents list: its key, its route and its row field. */
export const agentsList = { queryKey: keys.agents.list(), path: '/api/agents', field: 'agents' };

/** The options of the agents list. */
export const agentsQuery = (api: ApiClient) => listQuery<AgentsBody>(agentsList, api);

export function useAgents() {
  const api = useApi();
  return useQuery(agentsQuery(api));
}

/** One agent plus the request it waits on, so a decision renders with no transcript open. */
export function useAgent(agentId: AgentId | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.agents.detail(agentId ?? ''),
    queryFn: ({ signal }) => api.get<AgentDetail>(`/api/agents/${agentId}`, { signal }),
    enabled: agentId !== null,
  });
}

/** Every agent command changes the agent, its list row and the attention it raised. */
function useAgentMutation<V extends { agentId: AgentId }>(
  send: (api: ReturnType<typeof useApi>, vars: V) => Promise<unknown>,
) {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: V) => send(api, vars),
    onSuccess: (_result, vars) => {
      void queryClient.invalidateQueries({ queryKey: keys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: keys.agents.detail(vars.agentId) });
      void queryClient.invalidateQueries({ queryKey: keys.attention() });
    },
  });
}

export function useApprove() {
  return useAgentMutation(
    (api, vars: { agentId: AgentId; requestId: RequestId; remember?: boolean }) =>
      api.post(`/api/agents/${vars.agentId}/approve`, {
        requestId: vars.requestId,
        ...(vars.remember ? { remember: true } : {}),
      }),
  );
}

export function useDeny() {
  return useAgentMutation((api, vars: { agentId: AgentId; requestId: RequestId; reason: string }) =>
    api.post(`/api/agents/${vars.agentId}/deny`, {
      requestId: vars.requestId,
      reason: vars.reason,
    }),
  );
}

export function useAnswer() {
  return useAgentMutation(
    (api, vars: { agentId: AgentId; requestId: RequestId; answers: Record<string, string> }) =>
      api.post(`/api/agents/${vars.agentId}/answer`, {
        requestId: vars.requestId,
        answers: vars.answers,
      }),
  );
}

/**
 * The URL each upload gave back, not a path: the browser has never seen one,
 * and the server resolves this to the file the host reads. Omitted when there
 * are none, so an ordinary message keeps its shape.
 */
function attachmentsOf(attachments: { url: string }[] | undefined) {
  return attachments?.length ? { attachments: attachments.map((a) => ({ url: a.url })) } : {};
}

/** One message to a live agent. With `compact`, the agent compacts first. */
export function useSay() {
  return useAgentMutation(
    (
      api,
      vars: {
        agentId: AgentId;
        text: string;
        attachments?: { url: string }[];
        compact?: boolean;
      },
    ) =>
      api.post(`/api/agents/${vars.agentId}/say`, {
        text: vars.text,
        ...attachmentsOf(vars.attachments),
        ...(vars.compact ? { compact: true } : {}),
      }),
  );
}

/**
 * Run a shell command in the agent's directory and give it the output.
 *
 * Nothing is asked of the agent, so this is not a `say` with a prefix.
 */
export function useRun() {
  return useAgentMutation((api, vars: { agentId: AgentId; command: string }) =>
    api.post(`/api/agents/${vars.agentId}/run`, { command: vars.command }),
  );
}

/** Change a running agent's permission mode. The child's own status event moves the world. */
export function useSetMode() {
  return useAgentMutation((api, vars: { agentId: AgentId; mode: string }) =>
    api.post(`/api/agents/${vars.agentId}/set-mode`, { mode: vars.mode }),
  );
}

/**
 * Abandon the turn the agent is running, and leave the agent alive.
 *
 * The session tab's **Stop**; `useStop` below is the node card's **Terminate**.
 */
export function useInterrupt() {
  return useAgentMutation((api, vars: { agentId: AgentId }) =>
    api.post(`/api/agents/${vars.agentId}/interrupt`),
  );
}

/** The node card's **Terminate**, as an operation. See `useStartOperation`. */
export function useStop() {
  return useStartOperation((api, vars: { agentId: AgentId }) =>
    api.post<OperationStarted>(`/api/agents/${vars.agentId}/stop`),
  );
}

/** Start an exited agent again, as an operation. */
export function useResume() {
  return useStartOperation(
    (
      api,
      vars: {
        agentId: AgentId;
        text?: string;
        attachments?: { url: string }[];
        compact?: boolean;
      },
    ) =>
      api.post<OperationStarted>(`/api/agents/${vars.agentId}/resume`, {
        ...(vars.text ? { text: vars.text } : {}),
        ...attachmentsOf(vars.attachments),
        ...(vars.compact ? { compact: true } : {}),
      }),
  );
}

/**
 * Start the **Foreman**, or resume it. A live one starts nothing: the server answers its id.
 */
export function useStartForeman() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<OperationStarted | { agentId: AgentId }>('/api/foreman', {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.operations.list() });
      void queryClient.invalidateQueries({ queryKey: keys.agents.list() });
    },
  });
}

/**
 * Start an agent tied to no task. Resolves when the server takes it: opening
 * the worktree and starting the agent run on as an operation.
 */
export function useStartAgent() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: AgentStart) => api.post<OperationStarted>('/api/agents', vars),
    onSuccess: () => {
      // A new agent: no detail entry yet, and no attention it could have cleared.
      void queryClient.invalidateQueries({ queryKey: keys.agents.list() });
      void queryClient.invalidateQueries({ queryKey: keys.desk() });
    },
  });
}
