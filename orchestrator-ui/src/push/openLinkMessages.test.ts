import { describe, expect, it, vi } from 'vitest';
import { listenForOpenLink } from './openLinkMessages';

const post = (target: EventTarget, data: unknown) =>
  target.dispatchEvent(new MessageEvent('message', { data }));

describe('listenForOpenLink', () => {
  it('opens the URI of an open-link message, and no other message or one with no URI', () => {
    const target = new EventTarget();
    const openLink = vi.fn();
    const stop = listenForOpenLink(target, openLink);
    post(target, { type: 'open-link', uri: 'mael:task/northwind/NORT-7' });
    post(target, { type: 'other', uri: 'mael:task/northwind/NORT-8' });
    post(target, { type: 'open-link' });
    expect(openLink.mock.calls).toEqual([['mael:task/northwind/NORT-7']]);
    stop();
    post(target, { type: 'open-link', uri: 'mael:task/northwind/NORT-9' });
    expect(openLink).toHaveBeenCalledTimes(1);
  });
});
