import { useWaits } from '../shell/useWaits';

/** **Needs you**: what waits on the user, under the Desk filters. */
export function NeedsYou() {
  const { count } = useWaits();
  return <section aria-label="Needs you">{count === 0 && <p>Nothing needs you.</p>}</section>;
}
