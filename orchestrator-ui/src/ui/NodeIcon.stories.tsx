import type { Story } from '@ladle/react';
import { NodeIcon, type NodeState, type NodeWaits } from './NodeIcon';

export default { title: 'UI / NodeIcon' };

const ROWS: [string, NodeState, boolean, NodeWaits?][] = [
  ['Queued', 'queued', false],
  ['Working', 'working', false],
  ['Stopped', 'stopped', false],
  ['Unanswered', 'working', false, 'unanswered'],
  ['Attention', 'working', false, 'attention'],
  ['Built', 'queued', true],
  ['Built, working', 'working', true],
  ['Built, stopped', 'stopped', true],
  ['Built, attention', 'working', true, 'attention'],
  ['Done', 'done', true],
];

/** The node grammar at the live sizes (20, 16) and the rest sizes (14, 12), and selected. */
export const Grammar: Story = () => (
  <table style={{ padding: 'var(--u-3)', borderSpacing: 'var(--u-2) var(--u)' }}>
    <tbody>
      {ROWS.map(([label, state, built, waits]) => (
        <tr key={label}>
          <td>{label}</td>
          {[20, 16, 14, 12].map((size) => (
            <td key={size}>
              <NodeIcon state={state} built={built} waits={waits} size={size} />
            </td>
          ))}
          <td>
            <NodeIcon state={state} built={built} waits={waits} selected />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);
