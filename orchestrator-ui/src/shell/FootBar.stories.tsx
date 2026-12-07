import type { Story } from '@ladle/react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import { routes } from '../nav/routes';

export default { title: 'Shell / Phone' };

/** The app at a phone's width, on the mockup scenario, at `path`. */
const phone = (path: string): Story => {
  const story: Story = () => (
    <div style={{ height: '100vh' }}>
      <FakeApp
        scenario="mockup"
        router={createMemoryRouter(routes, { initialEntries: [path] })}
      />
    </div>
  );
  story.meta = { width: 'xsmall' };
  return story;
};

/**
 * The desk, with the foot bar: Desk, Needs you with its count, Tasks, More and New. Compare it
 * with `/brand/mockups/mobile.html`, in both schemes. Open More for Comms, Projects, Chat,
 * Console and About.
 */
export const Desk = phone('/desk/list');

/** Tasks: the top bar names the place, and the foot bar marks it. */
export const Tasks = phone('/tasks');

/**
 * The mobile graph: each project is one line down the screen. Compare it with the second phone
 * of `/brand/mockups/mobile.html`. Tap a fold line to show every node of its lane.
 */
export const Graph = phone('/desk/graph');

/**
 * Needs you: the attention items, the unanswered agents with a reply field, then the clean-up.
 * Compare it with the Needs you phone of `/brand/mockups/mobile.html`.
 */
export const NeedsYou = phone('/needs');

/**
 * A node's screen: the screen head (Back, the title, the lane tick, the worktree and the branch,
 * More) and the node tabs. Tap a tab to replace the screen; Back goes to the list.
 */
export const NodeScreen = phone('/desk/list/task/maelstrom/dep9');

/** The session of the node: the status row under the node tabs, and Stop in it. */
export const SessionScreen = phone('/desk/list/task/maelstrom/dep9?panel=session/ag000050');
