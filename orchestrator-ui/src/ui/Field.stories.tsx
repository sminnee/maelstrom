import { useState } from 'react';
import type { Story } from '@ladle/react';
import { Field } from './Field';
import { TextArea } from './TextArea';

export default { title: 'UI / Field and TextArea' };

/** A field, a select and the growing text area of the review dock. */
export const Fields: Story = () => {
  const [text, setText] = useState('Read the plan, then approve it or ask for changes.');
  return (
    <div style={{ display: 'grid', gap: 'var(--u-2)', width: 420, padding: 'var(--u-3)' }}>
      <Field label="title">{(id) => <input id={id} placeholder="What should change?" />}</Field>
      <Field label="project">
        {(id) => (
          <select id={id}>
            <option>maelstrom</option>
            <option>northwind</option>
          </select>
        )}
      </Field>
      <Field label="feedback">
        {(id) => <TextArea id={id} grow value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
    </div>
  );
};
