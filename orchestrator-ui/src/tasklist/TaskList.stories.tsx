import type { Story } from '@ladle/react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import { routes } from '../nav/routes';

export default { title: 'Tasks / Task list' };

/**
 * The Tasks pane, drawn by the real app on the mockup scenario. Compare it with
 * `/brand/mockups/views.html#view=tasks`, in both schemes: the node of each
 * row, the status and state column, the worktree column, and the open task.
 */
export const List: Story = () => (
  <div style={{ height: '100vh' }}>
    <FakeApp
      scenario="mockup"
      router={createMemoryRouter(routes, { initialEntries: ['/tasks'] })}
    />
  </div>
);

/** Every status: the All side of the switch. */
export const All: Story = () => (
  <div style={{ height: '100vh' }}>
    <FakeApp
      scenario="mockup"
      router={createMemoryRouter(routes, { initialEntries: ['/tasks?status=all'] })}
    />
  </div>
);
