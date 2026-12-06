import { describe, expect, it } from 'vitest';
import { outlineLeft } from './outlinePlace';

describe('outlineLeft', () => {
  it('puts the right edge one gap left of the content', () => {
    expect(outlineLeft({ contentLeft: 500, width: 220, gap: 24 })).toBe(256);
  });

  it('sits at the panel edge when there is no room', () => {
    expect(outlineLeft({ contentLeft: 120, width: 220, gap: 24 })).toBe(0);
    expect(outlineLeft({ contentLeft: 244, width: 220, gap: 24 })).toBe(0);
    expect(outlineLeft({ contentLeft: 245, width: 220, gap: 24 })).toBe(1);
  });
});
