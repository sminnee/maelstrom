import { useState } from 'react';
import type { Story } from '@ladle/react';
import { SegmentedControl } from './SegmentedControl';

export default { title: 'UI / SegmentedControl' };

export const TextAndIcons: Story = () => {
  const [mode, setMode] = useState<'graph' | 'kanban' | 'list'>('graph');
  const [tab, setTab] = useState<'plan' | 'changes'>('plan');
  return (
    <div style={{ display: 'flex', gap: 'var(--u-3)', padding: 'var(--u-3)' }}>
      <SegmentedControl
        label="Desk mode"
        items={[
          { id: 'graph', label: 'Graph', icon: 'graph' },
          { id: 'kanban', label: 'Kanban', icon: 'kanban' },
          { id: 'list', label: 'List', icon: 'list' },
        ]}
        pressed={mode}
        onPress={setMode}
      />
      <SegmentedControl
        label="View"
        items={[
          { id: 'plan', label: 'Plan' },
          { id: 'changes', label: 'Changes' },
        ]}
        pressed={tab}
        onPress={setTab}
      />
    </div>
  );
};
