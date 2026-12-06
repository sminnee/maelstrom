import type { Story } from '@ladle/react';
import { Reading, type ReadingGroup } from './Reading';

export default { title: 'UI / Reading' };

const groups: ReadingGroup[] = [
  {
    heading: 'Claude',
    lines: [
      { label: 'Week', value: '18%' },
      { label: '5 h window', value: '42%', tone: 'busy' },
    ],
  },
  {
    heading: 'GPT',
    lines: [
      { label: 'Week', value: '31%' },
      { label: '5 h window', value: '88%', tone: 'bad' },
    ],
  },
  {
    heading: 'Work',
    lines: [
      { label: 'Agents', value: '4 of 6 working' },
      { label: 'Gates', value: '2 of 8 running' },
    ],
  },
];

const actions = [
  { label: 'Budget', onSelect: () => {} },
  { label: 'Gate jobs', onSelect: () => {} },
];

/** The usage of the week in each tone. A click opens the popout. */
export const Tones: Story = () => (
  <div style={{ display: 'flex', gap: 'var(--u-3)', padding: 'var(--u-3)' }}>
    <Reading label="Week 18%" icon="gauge" value="18%" groups={groups} actions={actions} />
    <Reading label="Week 64%" icon="gauge" value="64%" tone="busy" groups={groups} />
    <Reading label="Week 92%" icon="gauge" value="92%" tone="bad" groups={groups} />
    <Reading label="Week 40%, reset" icon="gauge" value="40%" stale groups={groups} />
  </div>
);
