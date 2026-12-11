import { useQuery } from '@tanstack/react-query';
import type { MachineUsage } from '../protocol/entities';
import { useApi } from './ApiProvider';
import { hostPrefix } from './hosts';
import { keys } from './keys';

/** How often the server samples the machine, so a shorter poll reads nothing new. */
const USAGE_POLL_MS = 15_000;

export interface MachineUsageBody {
  /** `null` when the host has no reading. */
  usage: MachineUsage | null;
}

/** A host's **Machine usage**, read again every sample while the caller is mounted. */
export function useMachineUsage(host?: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.machineUsage(host),
    queryFn: ({ signal }) =>
      api.get<MachineUsageBody>(`${hostPrefix(host)}/machine/usage`, { signal }),
    refetchInterval: USAGE_POLL_MS,
  });
}
