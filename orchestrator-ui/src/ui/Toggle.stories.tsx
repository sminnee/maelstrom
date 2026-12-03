import { useState } from 'react';
import type { Story } from '@ladle/react';
import { Toggle } from './Toggle';

export default { title: 'UI / Toggle' };

export const OnAndOff: Story = () => {
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  return (
    <div style={{ display: 'flex', gap: 'var(--u-2)', padding: 'var(--u-3)' }}>
      <Toggle label="Auto-merge" on={on} onChange={setOn} />
      <Toggle label="Jig" on={off} onChange={setOff} />
      <Toggle label="Disabled" on={false} onChange={() => undefined} disabled />
    </div>
  );
};
