import type { Story } from '@ladle/react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import { routes } from '../nav/routes';

export default { title: 'About / About box' };

/**
 * The About box over the Tasks pane, drawn by the real app on the mockup scenario: this server
 * and the remote host cobalt, each with its line of the last 15 minutes. Compare it with
 * `/brand/mockups/views.html#view=about`, in both schemes. Press CPU for the other figure.
 */
export const TwoHosts: Story = () => (
  <div style={{ height: '100vh' }}>
    <FakeApp
      scenario="mockup"
      router={createMemoryRouter(routes, { initialEntries: ['/tasks?about=1'] })}
    />
  </div>
);
