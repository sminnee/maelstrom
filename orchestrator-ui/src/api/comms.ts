import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Comm } from '../protocol/entities';
import { useApi } from './ApiProvider';
import type { ApiClient } from './http';
import { keys } from './keys';
import { listQuery } from './listSource';

export interface CommsBody {
  comms: Comm[];
}

/** The fields of a comm the UI may write, all optional. Only the keys present are written. */
export interface CommEdit {
  title?: string;
  content?: string;
  recipients?: string[];
  category?: string;
  /** `''` or a project the world holds. */
  project?: string;
  /** One or two words no other comm uses, or `''` to show the id. See docs/specs/tasks/CONTEXT.md, "Comm codename". */
  codename?: string;
  /** `true` closes the comm and stamps `closedAt`; `false` opens it again. */
  closed?: boolean;
}

/** The comms list: its key, its route and its row field. */
export const commsList = { queryKey: keys.comms.list(), path: '/api/comms', field: 'comms' };

/** The options of the comms list. */
export const commsQuery = (api: ApiClient) => listQuery<CommsBody>(commsList, api);

/** Every comm, open and closed. The view filters in memory. */
export function useComms() {
  const api = useApi();
  return useQuery(commsQuery(api));
}

/** Every comm by its id, from the one comms query, so each card that draws a chip shares it. */
export function useCommsById(): ReadonlyMap<string, Comm> {
  const comms = useComms().data?.comms;
  return useMemo(() => new Map((comms ?? []).map((c) => [c.id, c])), [comms]);
}

export function useComm(commId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: keys.comms.detail(commId ?? ''),
    queryFn: ({ signal }) => api.get<Comm>(`/api/comms/${commId}`, { signal }),
    enabled: commId !== null,
  });
}

/** Write a new comm. It links to no task yet: a link is a task edit. */
export function useCreateComm() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: Omit<CommEdit, 'closed'> & { title: string }) =>
      api.post<{ id: string }>('/api/comms', vars),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.comms.list() }),
  });
}

/** Write the given fields of a comm, or close or reopen it. */
export function useUpdateComm() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { commId: string; fields: CommEdit }) =>
      api.patch(`/api/comms/${vars.commId}`, vars.fields),
    onSuccess: (_result, vars) => {
      void queryClient.invalidateQueries({ queryKey: keys.comms.list() });
      void queryClient.invalidateQueries({ queryKey: keys.comms.detail(vars.commId) });
    },
  });
}

/** **Draft updates**: a new update for each open comm with a queue. Answers the update ids. */
export function useDraftUpdates() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ ids: string[] }>('/api/comms/updates', {}),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.comms.all() }),
  });
}

/** What a draft update may change: its `content`, or `sent: true` once it went out. */
export interface CommUpdateEdit {
  content?: string;
  sent?: true;
}

/** Edit a draft update, or mark it sent. A sent update refuses both. */
export function useUpdateCommUpdate() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { commId: string; updateId: string; fields: CommUpdateEdit }) =>
      api.patch(`/api/comms/${vars.commId}/updates/${vars.updateId}`, vars.fields),
    onSuccess: (_result, vars) => {
      void queryClient.invalidateQueries({ queryKey: keys.comms.list() });
      void queryClient.invalidateQueries({ queryKey: keys.comms.detail(vars.commId) });
    },
  });
}
