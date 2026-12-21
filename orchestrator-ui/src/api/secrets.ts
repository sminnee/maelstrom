import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { freePrompts } from '../selectors/prompts';
import { useApi } from './ApiProvider';
import { SLOW_CALL_TIMEOUT_MS } from './http';
import { keys } from './keys';
import { useWorld } from './useWorld';

/** Whether the **Secret store** exists yet, and whether it is locked. */
export interface SecretStoreState {
  exists: boolean;
  locked: boolean;
}

/** What the store says about a Secret: never its value. `project` is `null` for the global scope. */
export interface SecretRow {
  name: string;
  project: string | null;
  setAt: string;
}

/**
 * Read the secrets queries again when an **Unlock prompt** opens or clears. A `mael secret set`
 * in a shell shows on the next focus: no change notice names a Secret.
 */
function useFreshOnUnlockPrompt() {
  const { world } = useWorld();
  const queryClient = useQueryClient();
  const open = freePrompts(world).find((p) => p.kind === 'secret_unlock')?.id ?? null;
  // The queries fetch on mount already: only a change of the prompt asks again.
  const seen = useRef(open);
  useEffect(() => {
    if (seen.current === open) return;
    seen.current = open;
    void queryClient.invalidateQueries({ queryKey: keys.secrets.all() });
  }, [open, queryClient]);
}

/** The store's state. */
export function useSecretStore() {
  const api = useApi();
  useFreshOnUnlockPrompt();
  return useQuery({
    queryKey: keys.secrets.store(),
    queryFn: ({ signal }) => api.get<SecretStoreState>('/api/secret-store', { signal }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}

/** Each Secret of each scope. Works on a locked store. */
export function useSecretList() {
  const api = useApi();
  useFreshOnUnlockPrompt();
  return useQuery({
    queryKey: keys.secrets.list(),
    queryFn: ({ signal }) =>
      api.get<{ locked: boolean; secrets: SecretRow[] }>('/api/secrets', { signal }),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
}

const secretPath = (name: string) => `/api/secrets/${encodeURIComponent(name)}`;

/**
 * The store's writes and the **Reveal**. Plain calls, not mutations: a mutation keeps its
 * variables and its result in the cache, and a passphrase, a typed value or a revealed value
 * must stay in the component that holds it.
 */
export function useSecretActions() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMemo(() => {
    const refresh = () => queryClient.invalidateQueries({ queryKey: keys.secrets.all() });
    return {
      /** Unlock the store, or with `create` make it and set its passphrase. */
      unlock: async (passphrase: string, create: boolean) => {
        await api.post<SecretStoreState>(
          '/api/secret-store/unlock',
          { passphrase, create },
          { timeoutMs: SLOW_CALL_TIMEOUT_MS },
        );
        // No wait: the waiting starts go out before the cleared prompt closes their dialog.
        void refresh();
      },
      /** Set or replace the Secret `name` of `project`, or of the global scope. */
      set: async (name: string, value: string, project: string | null) => {
        await api.put<SecretRow>(secretPath(name), { value, project });
        await refresh();
      },
      remove: async (name: string, project: string | null) => {
        const query = project ? `?project=${encodeURIComponent(project)}` : '';
        await api.delete(secretPath(name) + query);
        await refresh();
      },
      /** The value of one Secret, after a Passkey prompt for that one Secret. */
      reveal: async (name: string, project: string | null): Promise<string> => {
        const optionsJSON = await api.post<PublicKeyCredentialRequestOptionsJSON>(
          `${secretPath(name)}/reveal/options`,
          { project },
        );
        const credential = await startAuthentication({ optionsJSON });
        const reply = await api.post<{ value: string }>(`${secretPath(name)}/reveal`, {
          project,
          credential,
        });
        return reply.value;
      },
    };
  }, [api, queryClient]);
}
