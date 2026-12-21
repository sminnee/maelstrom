import type { Story } from '@ladle/react';
import { MemoryNav } from '../nav/MemoryNav';
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { createFakeServer } from '../fake/fakeServer';
import { makeWorktree } from '../fake/fixtures';
import { SCENARIOS } from '../fake/scenarios';
import { TaskNode } from './TaskNode';
import { LinkHandleContext } from './useLinkDrag';
import { useWaitingTool } from './useWaitingTool';
import type { GraphNode } from '../selectors/graph';
import { comm } from '../fake/seedWorld';
import { nodeLook } from './nodeLook';
import { byState, idle, stopped, withComms, withFooter } from './taskNode.fixture';

export default { title: 'Canvas / TaskNode' };

/**
 * The node needs the API and the router, and no live server. It takes the suite's own fake,
 * which answers that route with a real `ApiClient`. A hand-rolled stub cast to
 * the interface would go on typechecking after the node called a route it does
 * not implement, and fail in the browser instead.
 */
const server = createFakeServer();
const { api } = server;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});

function Board({ children }: { children: ReactNode }) {
  return (
    <ApiProvider api={api} queryClient={queryClient}>
      <div
        style={{
          padding: 'var(--u-3)',
          fontFamily: 'var(--font-ui)',
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--u-3)',
          alignItems: 'flex-start',
        }}
      >
        <MemoryNav>{children}</MemoryNav>
      </div>
    </ApiProvider>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        fontSize: 'var(--text-small)',
        letterSpacing: 'var(--tracking-micro)',
        textTransform: 'uppercase',
        color: 'var(--slate)',
      }}
    >
      {children}
    </span>
  );
}

/** The node as the graph draws it, at the top left of a box the size of its place. */
function Node({ node, primary = false }: { node: GraphNode; primary?: boolean }) {
  const look = nodeLook(node);
  // The canvas reads the first tool from the world; the story's world is its fake server's.
  const waiting = useWaitingTool(node, look);
  return (
    <div style={{ position: 'relative', width: 160, height: 140 }}>
      <TaskNode
        node={node}
        look={look}
        x={24}
        y={24}
        boxed={false}
        expanded={false}
        selected={false}
        focused={false}
        primary={primary}
        waiting={waiting}
      />
    </div>
  );
}

function Cell({
  label,
  node,
  primary = false,
}: {
  label: string;
  node: GraphNode;
  primary?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--u)' }}>
      <Label>{label}</Label>
      <Node node={node} primary={primary} />
    </div>
  );
}

/**
 * Every state at once. The set only reads as a ladder side by side: this is
 * where you check that stopped is clearly not the same thing as done.
 */
export const AllStates: Story = () => (
  <Board>
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
        gap: 'var(--u-3)',
        width: '100%',
      }}
    >
      {byState.map(({ state, label, node }) => (
        <Cell key={state} label={`${state} · ${label}`} node={node} />
      ))}
    </div>
  </Board>
);

/**
 * The quiet action of each node that waits on the user: its first **Stage tool** below the title.
 * The first attention node has its action in Seal text; a card has it in Ink, a small node in
 * Slate. Check that the action line does not reach the next row of the graph (140 px).
 */
export const WaitingActions: Story = () => {
  const waiting = byState.filter(({ state }) =>
    ['needs-attention', 'unanswered', 'ready', 'exited', 'awaiting-merge', 'done'].includes(state),
  );
  return (
    <Board>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
          gap: 'var(--u-3)',
          width: '100%',
        }}
      >
        {waiting.map(({ state, label, node }, i) => (
          <Cell key={state} label={`${state} · ${label}`} node={node} primary={i === 0} />
        ))}
      </div>
    </Board>
  );
};

/**
 * The pair the split exists for. A process that is up and waiting at a prompt,
 * against one that has ended and can be resumed.
 */
export const IdleVsStopped: Story = () => (
  <Board>
    <div style={{ display: 'flex', gap: 'var(--u-3)', alignItems: 'flex-start' }}>
      <Cell label={`idle · ${idle.label}`} node={idle.node} />
      <Cell label={`stopped · ${stopped.label}`} node={stopped.node} />
    </div>
  </Board>
);

/** A working node moved to a worktree of its own, so an operation can mark it alone. */
const onWorktree = (id: string, nato: string): GraphNode => {
  const working = byState.find((n) => n.state === 'working')!.node;
  return { ...working, id, worktree: makeWorktree({ id, nato, branch: `feat/${nato}` }) };
};
const underOperation = {
  running: onWorktree('maelstrom-alpha', 'alpha'),
  refused: onWorktree('maelstrom-bravo', 'bravo'),
  failed: onWorktree('northwind-delta', 'delta'),
  clean: onWorktree('northwind-alpha', 'alpha'),
};
// The board scenario's operations, on the worktrees the nodes above stand in.
server.world.operations = SCENARIOS['operations-board'].build().world.operations;

/**
 * A node under each end an operation reaches, beside a clean one. Check the
 * hatch drifts and the words stay legible under it, in light and in dark.
 */
export const UnderOperation: Story = () => (
  <Board>
    <div style={{ display: 'flex', gap: 'var(--u-3)', alignItems: 'flex-start' }}>
      {Object.entries(underOperation).map(([label, node]) => (
        <Cell key={label} label={label} node={node} />
      ))}
    </div>
  </Board>
);

// The comms the nodes below feed, from the fake server the story reads.
for (const c of [
  comm({ id: 'c1', title: 'Order export is live', codename: 'Lantern' }),
  comm({ id: 'c2', title: 'Refunds retry on their own', codename: 'Night Owl' }),
  comm({ id: 'c3', title: 'No codename yet: the id stands in' }),
  comm({ id: 'c-long', title: 'Auth tokens rotate', codename: 'Thunderbird Lighthouse' }),
]) {
  server.world.comms[c.id] = c;
}

/** The comms below a quiet title, in the one comm colour. Check it in light and in dark. */
export const FeedsComms: Story = () => (
  <Board>
    <div style={{ display: 'flex', gap: 'var(--u-3)', alignItems: 'flex-start' }}>
      {withComms.map(({ label, node }) => (
        <Cell key={label} label={label} node={node} />
      ))}
    </div>
  </Board>
);

/**
 * The two **Link handle**s of a task node, shown as a hover shows them: a (+) in Slate on the
 * line of the node, 10 px from the shape, each side. Check them on a quiet node and a card.
 */
export const LinkHandles: Story = () => (
  <Board>
    <style>{'[data-link-side] { opacity: 1 !important; }'}</style>
    <LinkHandleContext value={() => {}}>
      <div
        style={{ display: 'flex', gap: 'var(--u-3)', alignItems: 'flex-start', paddingLeft: 16 }}
      >
        {byState
          .filter(({ state }) => ['ready', 'working', 'needs-attention'].includes(state))
          .map(({ state, label, node }) => (
            <Cell key={state} label={`${state} · ${label}`} node={node} />
          ))}
      </div>
    </LinkHandleContext>
  </Board>
);

/**
 * The footer of a node card: the **Dev env lozenge**, then the **Gate lozenge**. Check that the
 * two sit on one row, and that the last card has no footer.
 */
export const Footer: Story = () => (
  <Board>
    <div style={{ display: 'flex', gap: 'var(--u-3)', alignItems: 'flex-start' }}>
      {withFooter.map(({ label, node }) => (
        <Cell key={label} label={label} node={node} />
      ))}
    </div>
  </Board>
);
