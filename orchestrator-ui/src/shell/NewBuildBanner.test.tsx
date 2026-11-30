import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { NewBuildBanner } from './NewBuildBanner';
import { CHECK_INTERVAL_MS } from '../live/newBuild';
import { useAppStore } from '../store/store';

const page = (src: string) =>
  `<!doctype html><html><head><script type="module" src="${src}"></script></head><body></body></html>`;

/** Gives this test page the entry script `src`, as a built page has. */
function openPage(src: string) {
  const script = document.createElement('script');
  script.type = 'module';
  script.setAttribute('src', src);
  document.head.append(script);
}

function reply(status: number, body = '', etag = '"e1"') {
  return new Response(status === 304 ? null : body, { status, headers: { ETag: etag } });
}

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
}

function bringToFront() {
  setVisibility('visible');
  document.dispatchEvent(new Event('visibilitychange'));
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  useAppStore.getState().setConnection('live');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetchMock.mockReset();
  setVisibility('visible');
  document.head.querySelectorAll('script[type="module"]').forEach((s) => s.remove());
});

const banner = () => screen.queryByText(/A new version of maelstrom is available/);

describe('NewBuildBanner', () => {
  it('shows the bar when the page comes to the front and the server has a new build', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    expect(banner()).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/', expect.objectContaining({ cache: 'no-store' }));
  });

  it('reloads the page on a click of Reload', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalled();
  });

  it('shows nothing when the server still has the build the page runs', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-old.js')));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    expect(fetchMock).toHaveBeenCalled();
    expect(banner()).not.toBeInTheDocument();
  });

  it('sends the ETag of the last reply', async () => {
    openPage('/assets/index-old.js');
    fetchMock
      .mockResolvedValueOnce(reply(200, page('/assets/index-old.js'), '"e1"'))
      .mockResolvedValueOnce(reply(304));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    await act(async () => bringToFront());
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ headers: { 'If-None-Match': '"e1"' } });
    expect(banner()).not.toBeInTheDocument();
  });

  it('shows nothing when the server answers with a page that is not a build', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, '<html><body>Sign in</body></html>'));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    expect(fetchMock).toHaveBeenCalled();
    expect(banner()).not.toBeInTheDocument();
  });

  it('shows nothing when the check fails', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    expect(banner()).not.toBeInTheDocument();
  });

  it('never checks a page the Vite dev server serves', async () => {
    openPage('/src/main.tsx');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    render(<NewBuildBanner />);
    await act(async () => bringToFront());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(banner()).not.toBeInTheDocument();
  });

  it('checks when the change stream comes back after a drop', async () => {
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    render(<NewBuildBanner />);
    await act(async () => useAppStore.getState().setConnection('reconnecting'));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => useAppStore.getState().setConnection('live'));
    expect(banner()).toBeInTheDocument();
  });

  it('checks every ten minutes while the page is visible', async () => {
    vi.useFakeTimers();
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    render(<NewBuildBanner />);
    await act(async () => vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(banner()).toBeInTheDocument();
  });

  it('does not check while the page is hidden', async () => {
    vi.useFakeTimers();
    setVisibility('hidden');
    openPage('/assets/index-old.js');
    fetchMock.mockResolvedValue(reply(200, page('/assets/index-new.js')));
    render(<NewBuildBanner />);
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
