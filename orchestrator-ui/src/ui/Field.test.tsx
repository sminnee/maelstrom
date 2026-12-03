import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from './Field';
import { TextArea } from './TextArea';

describe('Field', () => {
  it('ties its label to the control it holds', () => {
    render(
      <>
        <Field label="Title">{(id) => <input id={id} />}</Field>
        <Field label="Description">{(id) => <TextArea id={id} grow />}</Field>
      </>,
    );
    expect(screen.getByLabelText('Title').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Description').tagName).toBe('TEXTAREA');
  });
});
