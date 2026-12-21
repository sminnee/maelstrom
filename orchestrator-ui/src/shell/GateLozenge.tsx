import type { WorktreeGate } from '../protocol/entities';
import { useAppStore } from '../store/store';
import styles from './GateLozenge.module.css';

/**
 * The **Gate lozenge**: see CONTEXT.md. A pill in the gate tone that names the gate
 * that runs now, or the queue place.
 */
export function GateLozenge({
  gate,
  interactive = true,
  compact = false,
  className,
}: {
  /** Says only "gate", or "queued": the node card footer, where the reading is the aria label. */
  compact?: boolean;
  gate: WorktreeGate;
  /**
   * Set false where the lozenge sits inside a link or a button, which may not
   * nest one. The reading survives; only the click goes.
   */
  interactive?: boolean;
  className?: string;
}) {
  const openGates = useAppStore((s) => s.openGates);
  const queued = gate.state === 'queued';
  const full = queued ? `queued ${gate.queuePosition ?? '?'}` : (gate.gate ?? 'gates');
  const text = compact ? (queued ? 'queued' : 'gate') : full;
  const reading = queued ? full : gate.gate ? `${gate.gate} ${gate.state}` : gate.state;
  const shared = {
    className: `${styles.chip} ${className ?? ''}`,
    'data-state': gate.state,
    'data-throb': gate.state === 'running' || undefined,
  };
  if (!interactive) {
    return (
      <span {...shared} aria-label={`gate job ${gate.jobId}: ${reading}`}>
        {text}
      </span>
    );
  }
  return (
    <button
      type="button"
      {...shared}
      aria-label={`gate job ${gate.jobId}: ${reading}, open the gate jobs`}
      onClick={(event) => {
        // The node under it opens on a click too.
        event.stopPropagation();
        openGates(gate.jobId);
      }}
    >
      {text}
    </button>
  );
}
