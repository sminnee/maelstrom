import type { ReactNode } from 'react';
import { FactsRow } from '../ui/meta/FactsRow';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { nodeLook, nodeNote, type NodeLook } from '../canvas/nodeLook';
import { stateWords } from '../canvas/NodeText';
import { NodeAction } from '../canvas/NodeAction';
import { useWaitingTool } from '../canvas/useWaitingTool';
import { cardPr } from '../selectors/cardPr';
import { isLive, nodeTitle, type GraphNode } from '../selectors/graph';
import { documentTab, sessionTab } from '../selectors/tabs';
import { worktreeHost } from '../selectors/worktrees';
import { useAgentStream } from '../live/useAgentStream';
import { LastSaid } from '../session/LastSaid';
import { ReplyField } from '../session/ReplyField';
import { PanelLink } from '../shell/PanelLink';
import { useWaits } from '../shell/useWaits';
import { Icon } from '../ui/Icon';
import { NodeIcon } from '../ui/NodeIcon';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import { ProjectRef } from '../ui/meta/ProjectRef';
import { projectLaneColour, projectOrder } from '../selectors/laneColour';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { useNow } from '../ui/useNow';
import { PromptCard, PromptCards } from '../prompts/PromptCard';
import styles from './NeedsYou.module.css';

/** **Needs you**, under the Desk filters. A group with no row does not show. */
export function NeedsYou() {
  const { nodes, attention, unanswered, prompts } = useWaits();
  const cleanUp = nodes.filter((n) => {
    const look = nodeLook(n);
    return look.built && look.cleanUp && !isLive(n.agent);
  });
  const empty = prompts.length + attention.length + unanswered.length + cleanUp.length === 0;
  // A view has one primary button: the first Review.
  const lead = attention.find((n) => reviewTab(n))?.id;
  return (
    <section className={styles.needs} aria-label="Needs you" data-testid="needs-you">
      {empty && <p className={styles.empty}>Nothing needs you.</p>}
      {prompts.length > 0 && (
        <section className={styles.group} aria-label="Server prompts">
          <h2 className={`eyebrow ${styles.eyebrow}`}>Server prompts</h2>
          {prompts.map((item) => (
            <article key={item.id} className={styles.card} data-testid="need-prompt">
              <PromptCard item={item} />
            </article>
          ))}
        </section>
      )}
      <Group name="Attention items" rows={attention}>
        {(node) => <NeedCard key={node.id} node={node} primary={node.id === lead} />}
      </Group>
      <Group name="Unanswered agents" rows={unanswered}>
        {(node) => <NeedCard key={node.id} node={node} primary={false} />}
      </Group>
      <Group name="Clean-up" rows={cleanUp}>
        {(node) => <CleanUpRow key={node.id} node={node} />}
      </Group>
    </section>
  );
}

function Group({
  name,
  rows,
  children,
}: {
  name: string;
  rows: GraphNode[];
  children: (node: GraphNode, index: number) => ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <section className={styles.group} aria-label={name}>
      <h2 className={`eyebrow ${styles.eyebrow}`}>{name}</h2>
      {rows.map(children)}
    </section>
  );
}

/** The project, then the worktree. */
function Where({ node }: { node: GraphNode }) {
  const { idPrefix } = useOwnHost();
  const { world } = useWorld();
  return (
    <>
      <ProjectRef name={node.groupId} lane={projectLaneColour(projectOrder(world), node.groupId)} />
      {node.worktree && (
        <WorktreeChip name={node.worktree.nato} host={worktreeHost(node.worktree, idPrefix)} />
      )}
    </>
  );
}

/**
 * One wait: the node, the title and where it is, the wait words and the id, then the answer. An
 * attention item has its note, Review and Session. An unanswered agent has Last said, a reply
 * field and Session.
 */
function NeedCard({ node, primary }: { node: GraphNode; primary: boolean }) {
  const { idPrefix } = useOwnHost();
  const now = useNow();
  const look = nodeLook(node);
  const note = nodeNote(node);
  const { agent } = node;
  const unanswered = look.waits === 'unanswered' && agent;
  // Only the card of an unanswered agent opens a stream: it needs the full text.
  const transcript = useAgentStream(unanswered ? agent.id : null);
  return (
    <article
      className={styles.card}
      data-testid="need"
      data-task-id={node.id}
      data-waits={look.waits}
    >
      <div className={styles.head}>
        <NodeIcon state={look.mark} built={look.built} waits={look.waits} size={20} decorative />
        <div className={styles.headText}>
          <h3 className={styles.title}>{nodeTitle(node, idPrefix)}</h3>
          <FactsRow className={styles.facts}>
            <Where node={node} />
          </FactsRow>
        </div>
      </div>
      <FactsRow className={styles.facts}>
        <span className={look.waits === 'attention' ? styles.words : undefined}>
          {stateWords(node, look, now)}
        </span>
        {node.task && (
          <span className="truncate">
            <TaskId id={node.task.id} />
          </span>
        )}
      </FactsRow>
      {unanswered ? (
        <>
          <LastSaid agent={unanswered} items={transcript.items} clock={now} />
          <ReplyField agent={unanswered} />
          <div className={styles.acts} data-lead="ghost">
            <PanelLink tab={sessionTab(unanswered.id)} className={styles.session} icon={false}>
              <Icon name="session" />
              Session
            </PanelLink>
          </div>
        </>
      ) : (
        <>
          {note && <p className={`${styles.said} wrap`}>{note}</p>}
          <PromptCards items={node.attention} />
          <Answer node={node} primary={primary} />
        </>
      )}
    </article>
  );
}

/** The tab a wait's Review opens: the document the wait is on, else the session. */
function reviewTab(node: GraphNode) {
  const documentId = node.attention.find((a) => a.documentId)?.documentId;
  if (documentId) return documentTab(documentId);
  return node.agent ? sessionTab(node.agent.id) : null;
}

/** Review, then Session when Review opens a document. Each button but the view's lead is ghost. */
function Answer({ node, primary }: { node: GraphNode; primary: boolean }) {
  const review = reviewTab(node);
  const session = review?.kind === 'document' && node.agent ? sessionTab(node.agent.id) : null;
  return (
    <div className={styles.acts} data-lead={primary ? 'primary' : 'ghost'}>
      {review && (
        <PanelLink tab={review} className={styles.review} icon={false}>
          <Icon name="doc" />
          Review
        </PanelLink>
      )}
      {session && (
        <PanelLink tab={session} className={styles.session} icon={false}>
          <Icon name="session" />
          Session
        </PanelLink>
      )}
    </div>
  );
}

/** A built node that needs a clean-up: its facts, then its first stage tool. */
function CleanUpRow({ node }: { node: GraphNode }) {
  const { idPrefix } = useOwnHost();
  const look: NodeLook = nodeLook(node);
  const pr = cardPr(node);
  const first = useWaitingTool(node, look);
  return (
    <div className={styles.row} data-testid="clean-up" data-task-id={node.id}>
      <NodeIcon state={look.mark} built={look.built} waits={look.waits} size={14} decorative />
      <div className={styles.rowText}>
        <span className={styles.rowTitle}>{nodeTitle(node, idPrefix)}</span>
        <FactsRow className={styles.facts} as="span">
          {look.cleanUp && <CleanUpFlag kind={look.cleanUp} />}
          {pr && <PrRef pr={pr} />}
          {node.worktree && (
            <WorktreeChip name={node.worktree.nato} host={worktreeHost(node.worktree, idPrefix)} />
          )}
        </FactsRow>
      </div>
      {first && <NodeAction node={node} look={look} first={first} primary={false} />}
    </div>
  );
}
