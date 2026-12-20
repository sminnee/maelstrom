import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverPerfFlag } from './start';

afterEach(() => vi.unstubAllGlobals());

describe('serverPerfFlag', () => {
  it.each([
    ['on', () => Response.json({ enabled: true }), true],
    ['off', () => Response.json({ enabled: false }), false],
    ['a refusal', () => new Response('', { status: 401 }), false],
    [
      'a failure',
      () => {
        throw new TypeError('offline');
      },
      false,
    ],
  ])('reads %s', async (_name, reply, enabled) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply()),
    );

    expect(await serverPerfFlag()).toBe(enabled);
  });
});
