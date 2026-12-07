import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { LaneTick } from '../canvas/LaneTick';
import { cardOf } from '../nav/useCard';
import { useGo } from '../nav/useNav';
import { nodeTabs, type ScreenTab } from '../panel/nodeTabs';
import { TabPicker } from '../panel/TabPicker';
import { nodeWorktree, type GraphNode } from '../selectors/graph';
import { worktreeName } from '../selectors/worktrees';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { BranchRef } from '../ui/meta/BranchRef';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import styles from './ScreenHead.module.css';

/**
 * The **Screen head** of a pushed screen of the narrow layout: Back, the title, where the node
 * is (the lane tick, the worktree and the branch), and More, which opens the side sheet. A
 * node's screen has the **Node tabs** under it. The console and Chat have no node, so no tabs.
 */
export function ScreenHead({
  node,
  title,
  open,
  onBack,
  sheetOpen,
  onMore,
}: {
  node: GraphNode | undefined;
  title: string;
  /** The panel tab on screen; `null` on the node's detail. */
  open: ScreenTab | null;
  onBack: () => void;
  sheetOpen: boolean;
  onMore: () => void;
}) {
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  const where = node && nodeWorktree(world, node);
  return (
    <header className={styles.head} data-testid="screen-head">
      <div className={styles.row}>
        <IconButton icon="back" label="Back" className={styles.tool} onClick={onBack} />
        <div className={styles.text}>
          <h1 className={styles.title} data-testid="screen-title">
            {title}
          </h1>
          {node && (
            <div className={styles.facts}>
              <LaneTick project={node.groupId} />
              {where && <WorktreeChip name={worktreeName(where, idPrefix)} />}
              {where?.branch && <BranchRef branch={where.branch} />}
            </div>
          )}
        </div>
        <IconButton
          icon="more"
          label="More"
          className={styles.tool}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={onMore}
        />
      </div>
      {node && (node.task || where) && <NodeTabs node={node} open={open} />}
    </header>
  );
}

/** The **Node tabs**. A tap replaces the screen in history, so Back still goes to the view. */
function NodeTabs({ node, open }: { node: GraphNode; open: ScreenTab | null }) {
  const { world } = useWorld();
  const go = useGo();
  const where = nodeWorktree(world, node);
  const selected = open?.key ?? 'task';
  return (
    <div className={styles.tabs}>
      <div role="tablist" aria-label="Node tabs" className={styles.tabList}>
        {nodeTabs(world, node, open).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            className={styles.tab}
            aria-selected={t.key === selected}
            aria-label={t.count ? `${t.label}, ${t.count} files` : undefined}
            onClick={() => go({ card: cardOf(node), panel: t.tab }, { replace: true })}
          >
            <Icon name={t.icon} size={14} />
            <span className="truncate">{t.label}</span>
            {!!t.count && <b>{t.count}</b>}
          </button>
        ))}
      </div>
      {where && !where.isClosed && <TabPicker worktree={where} openKeys={open ? [open.key] : []} />}
    </div>
  );
}
