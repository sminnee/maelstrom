import type { Story } from '@ladle/react';
import { useState } from 'react';
import { PaneLink, PaneLinks } from './PaneLink';

export default { title: 'UI / Pane link' };

const PANES = ['Desk', 'Tasks', 'Comms', 'Projects', 'Chat'];

/** The five pane links of the top bar. A click moves the rule. */
export const Row: Story = () => {
  const [front, setFront] = useState('Desk');
  return (
    <div
      style={{ display: 'flex', height: 52, padding: '0 var(--u)', background: 'var(--ground)' }}
    >
      <PaneLinks label="Views">
        {PANES.map((pane) => (
          <PaneLink
            key={pane}
            href="#"
            on={pane === front}
            onClick={(e) => {
              e.preventDefault();
              setFront(pane);
            }}
          >
            {pane}
          </PaneLink>
        ))}
      </PaneLinks>
    </div>
  );
};
