/**
 * The open item's guard. On its own pane the open task or comm sits beside its list, and the
 * list stays usable, so a row click can replace an item that holds unsaved edits. While its
 * draft is dirty, the open editor holds the guard, and a move to another item asks it first.
 */
type Guard = (proceed: () => void) => void;

let held: Guard | null = null;

/** Hold the guard. The returned function lets it go, unless another editor took it since. */
export function holdOpenGuard(guard: Guard): () => void {
  held = guard;
  return () => {
    if (held === guard) held = null;
  };
}

/** Run `proceed` now, or hand it to the guard, which runs it once the user discards. */
export function guarded(proceed: () => void): void {
  if (held) held(proceed);
  else proceed();
}
