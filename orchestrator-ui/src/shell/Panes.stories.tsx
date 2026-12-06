import type { Story } from '@ladle/react';
import { createMemoryRouter } from 'react-router';
import { FakeApp } from '../fake/FakeApp';
import type { ScenarioName } from '../fake/scenarios';
import { routes } from '../nav/routes';

export default { title: 'Panes / Other panes' };

/**
 * The panes and dialogs that follow the brand without a mockup of their own, drawn by the real
 * app on the fake server. Check each in both schemes: one hairline per edge, Slate labels, one
 * Ink action per dock.
 */
function At({ url, scenario = 'desk' }: { url: string; scenario?: ScenarioName }) {
  return (
    <div style={{ height: '100vh' }}>
      <FakeApp scenario={scenario} router={createMemoryRouter(routes, { initialEntries: [url] })} />
    </div>
  );
}

/** The comm list, with the comm c2 open beside it. */
export const Comms: Story = () => <At scenario="comms" url="/comms?cdetail=c2" />;

/** The project list. */
export const Projects: Story = () => <At url="/projects" />;

/** The Project dialog on its Worktrees tab, with the Open or All switch. */
export const ProjectDialog: Story = () => <At url="/projects?detail=northwind&dtab=worktrees" />;

/** New work, on the Task kind. */
export const NewWork: Story = () => <At url="/desk?new=1" />;
