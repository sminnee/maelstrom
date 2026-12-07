import { useOwnHost } from '../api/host';
import { useCommsById } from '../api/comms';
import { useCommDetail } from '../nav/useOverlays';
import { useUnitOperation } from '../console/useConsole';
import { phaseLabel } from '../protocol/phase';
import { driftLabel } from '../protocol/progress';
import { ago } from '../protocol/time';
import { commLabel } from '../selectors/comms';
import type { GraphNode } from '../selectors/graph';
import { nodeTitle } from '../selectors/graph';
import { cardPr } from '../selectors/cardPr';
import { nodeUnit, unitWords } from '../selectors/operations';
import { Icon } from '../ui/Icon';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { CommRef } from '../ui/meta/CommRef';
import { PrRef } from '../ui/meta/PrRef';
import { useNow } from '../ui/useNow';
import type { NodeLook } from './nodeLook';
import { GateLozenge } from '../shell/GateLozenge';
import styles from './NodeText.module.css';

/**
 * The state words of a node. A node that waits names the wait. A node with
 * an agent names its phase, or "Idle", or "Free agent". Each other node says
 * its progress words.
 */
export function stateWords(node: GraphNode, look: NodeLook, now: number): string {
  const { progress } = node;
  // An attention node names its wait, as the attention item says it.
  if (look.waits === 'attention') return node.reason || progress.words;
  if (look.waits === 'unanswered') {
    const age = ago(node.agent?.lastMessageAt ?? '', now);
    return age ? `Unanswered · ${age}` : 'Unanswered';
  }
  if (look.waits === 'merge') return 'Ready to merge';
  if (look.mark !== 'working') return progress.words;
  if (progress.state === 'idle') return 'Idle';
  if (node.kind === 'freeAgent') return 'Free agent';
  const phase = node.phase ? phaseLabel(node.phase) : null;
  const extra = progress.words !== 'Working' ? progress.words : null;
  return [phase, extra].filter(Boolean).join(' · ') || progress.words;
}

/** The note of a node: the agent's own note, else what it last said. */
export function nodeNote(node: GraphNode): string {
  return node.agent?.lastNote || node.agent?.lastMessage || '';
}

/**
 * The comms of a task, each as its Comm codename. `interactive` makes each a
 * button that opens the comm over the view; a surface inside a link passes
 * false, as a link may not hold a button.
 */
export function CommRefs({
  ids,
  interactive = false,
}: {
  ids: readonly string[];
  interactive?: boolean;
}) {
  const byId = useCommsById();
  const detail = useCommDetail();
  return (
    <>
      {ids.map((id) => {
        const comm = byId.get(id);
        const label = comm ? commLabel(comm) : id;
        if (!interactive) return <CommRef key={id} codename={label} />;
        return (
          <button
            key={id}
            type="button"
            className={`bareButton ${styles.commButton}`}
            title={comm?.title ? `${label}: ${comm.title}` : label}
            onClick={(e) => {
              // The node behind it is itself a click target: opening the comm must not expand it.
              e.stopPropagation();
              detail.open(id);
            }}
          >
            <CommRef codename={label} />
          </button>
        );
      })}
    </>
  );
}

/** The flag of a node whose task file and agent disagree. The card's menu holds the fix. */
export function DriftFlag({ node }: { node: GraphNode }) {
  const { drift } = node.progress;
  if (!drift) return null;
  const label = driftLabel(node.progress);
  return (
    <span className={styles.drift} role="img" aria-label={label} title={label} data-drift={drift}>
      <Icon name="warn" size={13} />
    </span>
  );
}

/**
 * The text of a node. A node that works or waits is a card: the title, a row
 * of facts and the note. Each other node is one quiet title, with the
 * clean-up flag before it, and its operation, its gate lozenge and its comms below. `boxed` leaves the PR out of
 * a card in a worktree box, whose label shows it.
 */
export function NodeText({
  node,
  look,
  boxed = false,
  interactive = true,
  project = null,
}: {
  node: GraphNode;
  look: NodeLook;
  boxed?: boolean;
  /** False inside a link: the comms and the gate lozenge are then text, not buttons. */
  interactive?: boolean;
  /** Named before the title: see `TaskNode`'s `foreign`. */
  project?: string | null;
}) {
  const tag = project && <span className={styles.project}>{`${project} · `}</span>;
  const title = nodeTitle(node, useOwnHost().idPrefix);
  const now = useNow();
  const op = useUnitOperation(nodeUnit(node));
  const comms = node.task?.comms ?? [];
  // The **Gate lozenge** of the node's worktree: the node of each task there names its gate.
  const gate = node.worktree?.gate;
  if (look.prominence !== 'card') {
    return (
      <>
        <div className={styles.quietTitle} title={title}>
          {look.cleanUp && <CleanUpFlag kind={look.cleanUp} iconOnly />}
          <DriftFlag node={node} />
          {tag}
          {title}
        </div>
        {/* An operation on a quiet node says what it does, or why it was refused. */}
        {op && <div className={styles.quietOp}>{unitWords(op)}</div>}
        {(comms.length > 0 || gate) && (
          <div className={styles.comms}>
            {gate && <GateLozenge gate={gate} interactive={interactive} />}
            <CommRefs ids={comms} interactive={interactive} />
          </div>
        )}
      </>
    );
  }
  const pr = boxed && look.built ? undefined : cardPr(node);
  const note = nodeNote(node);
  return (
    <>
      <div className={styles.cardTitle} title={title}>
        {tag}
        {title}
      </div>
      <div className={styles.facts} data-testid="node-facts">
        <span className={look.waits === 'attention' ? styles.needs : undefined}>
          {op ? unitWords(op) : stateWords(node, look, now)}
        </span>
        {pr && <PrRef pr={pr} />}
        {look.cleanUp && <CleanUpFlag kind={look.cleanUp} />}
        <DriftFlag node={node} />
        {gate && <GateLozenge gate={gate} interactive={interactive} />}
        <CommRefs ids={comms} interactive={interactive} />
      </div>
      {note && <div className={styles.cardNote}>{note}</div>}
    </>
  );
}
