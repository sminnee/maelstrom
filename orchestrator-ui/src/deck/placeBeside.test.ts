import { describe, expect, it } from 'vitest';
import { placeBeside } from './placeBeside';

const bounds = { left: 0, top: 0, right: 1200, bottom: 800 };
const card = { width: 340, height: 400 };
const at = (left: number, top: number) => ({ left, top, right: left + 200, bottom: top + 60 });

describe('placeBeside', () => {
  it('puts the card right of the clicked card, top level with it, when it fits', () => {
    expect(placeBeside(at(100, 120), card, bounds)).toEqual({ left: 308, top: 120 });
  });

  it('puts the card left of the clicked card when the right side has no room', () => {
    expect(placeBeside(at(900, 120), card, bounds)).toEqual({ left: 552, top: 120 });
  });

  it('moves the card up so it ends inside the bounds', () => {
    expect(placeBeside(at(100, 600), card, bounds)).toEqual({ left: 308, top: 392 });
  });

  it('keeps the card inside the bounds when neither side has room', () => {
    const narrow = { left: 0, top: 0, right: 600, bottom: 800 };
    expect(placeBeside(at(200, 120), card, narrow)).toEqual({ left: 252, top: 120 });
  });

  it('puts the top of a card taller than the bounds at the top of the bounds', () => {
    expect(placeBeside(at(100, 120), { width: 340, height: 900 }, bounds)).toEqual({
      left: 308,
      top: 8,
    });
  });
});
