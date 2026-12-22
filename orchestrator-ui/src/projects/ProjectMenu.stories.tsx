import type { Story } from '@ladle/react';
import { useState } from 'react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import { routes } from '../nav/routes';

export default { title: 'Projects / Project menu' };

/**
 * The seeded desk, where each lane head has its ▾ Project menu.
 *
 * What these stories answer that the suite cannot: whether the ▾ sits beside the name without
 * pushing the lane head wider than its lane, at the narrow canvas zoom too, and how the list
 * mode's subheading carries it. Zoom the canvas out, and check 390px.
 */
function Harness({ at }: { at: string }) {
  const [router] = useState(() => createMemoryRouter(routes, { initialEntries: [at] }));
  return (
    <div style={{ height: '100vh' }}>
      <FakeApp router={router} />
    </div>
  );
}

export const Graph: Story = () => <Harness at="/desk/graph" />;

export const Kanban: Story = () => <Harness at="/desk/kanban" />;

export const List: Story = () => <Harness at="/desk/list" />;
