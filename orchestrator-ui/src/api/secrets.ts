import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  base64URLStringToBuffer,
  bufferToBase64URLString,
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { freePrompts } from '../selectors/prompts';
import { useApi } from './ApiProvider';
import { SLOW_CALL_TIMEOUT_MS } from './http';
import { keys } from './keys';
import { useWorld } from './useWorld';

/** What the store holds for a passkey: a **Secret grant** that waits for a touch, or a copy of the key. */
export type PasskeySecrets = 'granted' | 'unlocks';

/**
 * Whether the **Secret store** exists yet, and whether it is locked. `passkeyUnlock` says
 * whether any passkey can unlock it. `thisPasskey` is what it holds for this browser's passkey.
 */
export interface SecretStoreState {
  exists: boolean;
  locked: boolean;
  passkeyUnlock: boolean;
  thisPasskey: PasskeySecrets | null;
}

/** The refusal of a passkey whose authenticator gives no PRF output. */
export const NO_PRF = 'This passkey cannot unlock the Secret store. Use the passphrase.';

/** A copy of the bytes of `source`, which a browser gives as a buffer or as a view on one. */
function bufferOf(source: ArrayBufferLike | ArrayBufferView): ArrayBuffer {
  const bytes = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source);
  return bytes.slice().buffer;
}

/** Passkey options whose PRF salt the server sends as base64url, as JSON has no bytes. */
type PrfOptionsJSON = Omit<PublicKeyCredentialRequestOptionsJSON, 'extensions'> & {
  extensions: { prf: { eval: { first: string } } };
};

/**
 * A Passkey prompt that asks for the passkey's PRF output: the credential, and the output as
 * base64url. `startAuthentication` passes the extensions on as they are, so the salt goes as
 * bytes, and the output comes back as bytes that JSON drops. Throws {@link NO_PRF} when the
 * authenticator gives none.
 */
async function prfAssertion(optionsJSON: PrfOptionsJSON) {
  const salt = base64URLStringToBuffer(optionsJSON.extensions.prf.eval.first);
  const credential = await startAuthentication({
    optionsJSON: { ...optionsJSON, extensions: { prf: { eval: { first: salt } } } },
  });
  const { prf: outputs, ...others } = credential.clientExtensionResults ?? {};
  const first = outputs?.results?.first;
  if (!first) throw new Error(NO_PRF);
  return {
    credential: { ...credential, clientExtensionResults: others },
    prf: bufferToBase64URLString(bufferOf(first)),
  };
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
      /** Finish this passkey's **Secret grant**: one touch stores its copy of the store key. */
      finishPasskeyGrant: async () => {
        const options = await api.post<PrfOptionsJSON>('/api/secret-store/passkey/finish/options');
        await api.post<SecretStoreState>(
          '/api/secret-store/passkey/finish',
          await prfAssertion(options),
        );
        await refresh();
      },
      /** **Passkey unlock**: one touch of a passkey that can unlock the store. */
      unlockWithPasskey: async () => {
        const options = await api.post<PrfOptionsJSON>('/api/secret-store/passkey/unlock/options');
        await api.post<SecretStoreState>(
          '/api/secret-store/passkey/unlock',
          await prfAssertion(options),
          { timeoutMs: SLOW_CALL_TIMEOUT_MS },
        );
        // No wait: the waiting starts go out before the cleared prompt closes their dialog.
        void refresh();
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
