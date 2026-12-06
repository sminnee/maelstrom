import { useState } from 'react';
import type { Story } from '@ladle/react';
import { KnobSwitch } from './KnobSwitch';

export default { title: 'UI / KnobSwitch' };

export const OpenOrAll: Story = () => {
  const [two, setTwo] = useState<'open' | 'all'>('open');
  const [three, setThree] = useState<'zone' | 'line' | 'flat'>('line');
  return (
    <div style={{ display: 'flex', gap: 'var(--u-3)', padding: 'var(--u-3)' }}>
      <KnobSwitch
        label="Show"
        options={[
          { id: 'open', label: 'Open' },
          { id: 'all', label: 'All' },
        ]}
        value={two}
        onChange={setTwo}
      />
      <KnobSwitch
        label="List"
        options={[
          { id: 'zone', label: 'By zone' },
          { id: 'line', label: 'Line' },
          { id: 'flat', label: 'Flat' },
        ]}
        value={three}
        onChange={setThree}
      />
    </div>
  );
};

/** A status set picked in Filter that is neither Open nor All: no knob. */
export const NoKnob: Story = () => (
  <div style={{ padding: 'var(--u-3)' }}>
    <KnobSwitch
      label="Show"
      options={[
        { id: 'open', label: 'Open' },
        { id: 'all', label: 'All' },
      ]}
      value={null}
      onChange={() => {}}
    />
  </div>
);
