import styles from './NodeIcon.module.css';

export type NodeState = 'queued' | 'working' | 'stopped' | 'done';
export type NodeWaits = 'unanswered' | 'attention' | 'merge';

const STATE_WORDS: Record<NodeState, string> = {
  queued: 'Queued',
  working: 'Working',
  stopped: 'Stopped',
  done: 'Done',
};

const WAITS_WORDS: Record<NodeWaits, string> = {
  unanswered: 'waits on your answer',
  attention: 'needs your attention',
  merge: 'waits on your merge',
};

/** The words that name a node's state, for a screen reader and a title. */
function nodeIconName(state: NodeState, built: boolean, waits?: NodeWaits): string {
  const words = [
    built && state !== 'done' ? `Built, ${STATE_WORDS[state].toLowerCase()}` : STATE_WORDS[state],
  ];
  if (waits) words.push(WAITS_WORDS[waits]);
  return words.join(', ');
}

/**
 * The shape of a task's state: the guide's node table (Elements, Canvas). The
 * box is 14 px larger than the shape, so the ring has room.
 */
export function NodeIcon({
  state,
  built = false,
  waits,
  size = 20,
  selected = false,
  decorative = false,
}: {
  state: NodeState;
  built?: boolean;
  waits?: NodeWaits;
  size?: number;
  selected?: boolean;
  /** Hide it from the accessibility tree, where text beside it says the state. */
  decorative?: boolean;
}) {
  const r = size / 2;
  /* The brand's `--node-stroke` is the stroke at 20px; the icon scales it with its size. The
     geometry needs the number, so it is here as well as in the token. */
  const scale = size / 20;
  const sw = 4.5 * scale;
  const a = r - sw / 2;
  const box = size + 14;
  const done = state === 'done';
  const outline = (grow: number) =>
    built ? (
      <rect x={-a - grow} y={-a - grow} width={2 * (a + grow)} height={2 * (a + grow)} />
    ) : (
      <circle r={a + grow} />
    );
  const live = state === 'working' || waits !== undefined;
  const name = nodeIconName(state, built, waits);
  return (
    <svg
      className={styles.icon}
      width={box}
      height={box}
      viewBox={`${-box / 2} ${-box / 2} ${box} ${box}`}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      data-state={state}
      data-shape={done ? 'solid' : built ? 'square' : 'circle'}
      data-waits={waits}
      data-tone={!done && (live || built) ? 'ink' : 'slate'}
      data-selected={selected || undefined}
      style={{ '--sw': `calc(var(--node-stroke) * ${scale})` } as React.CSSProperties}
    >
      {done ? (
        <rect
          className={styles.solid}
          x={-r * 0.42}
          y={-r * 0.42}
          width={r * 0.84}
          height={r * 0.84}
        />
      ) : (
        <>
          {waits && <g className={styles.ring}>{outline(5.5)}</g>}
          <g className={styles.shape}>{outline(0)}</g>
          {state === 'working' && <circle className={styles.pip} r={r * 0.32} />}
          {state === 'stopped' && <path className={styles.bar} d={`M${-a * 0.42} 0H${a * 0.42}`} />}
        </>
      )}
    </svg>
  );
}
