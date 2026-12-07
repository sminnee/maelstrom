import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useDeskViewStore } from './deskViewStore';
import { useDeskView } from './useDeskView';

/** jsdom has no layout: the frame is this size. */
let frameSize = { width: 1000, height: 600 };
/** The height of the row above the plane that does not scale, as the zone heads. */
const TOP = 32;
/** Called on each render of the world, the frame's child. */
const worldRendered = vi.fn();

function World({ onNodeClick }: { onNodeClick?: () => void }) {
  worldRendered();
  return (
    <div style={{ transform: 'scale(var(--desk-zoom))' }}>
      <button type="button" onClick={onNodeClick}>
        node
      </button>
      <div data-no-pan data-testid="card" />
    </div>
  );
}

function Desk({ width = 2340, onNodeClick }: { width?: number; onNodeClick?: () => void }) {
  const { frameRef, frameProps, showPoint } = useDeskView({ width, top: TOP });
  return (
    <>
      <button type="button" data-no-pan onClick={() => showPoint(2000, 1000, false)}>
        show
      </button>
      <div ref={frameRef} data-testid="frame" {...frameProps}>
        <World onNodeClick={onNodeClick} />
      </div>
    </>
  );
}

const frame = () => screen.getByTestId('frame');

function scrolled(left: number, top: number) {
  frame().scrollLeft = left;
  frame().scrollTop = top;
}

beforeEach(() => {
  frameSize = { width: 1000, height: 600 };
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => frameSize.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => frameSize.height);
  useDeskViewStore.getState().reset();
  worldRendered.mockClear();
});

afterEach(() => vi.restoreAllMocks());

describe('useDeskView', () => {
  it('pans on a drag over 4 px, and holds back the click that ends it', () => {
    const onNodeClick = vi.fn();
    render(<Desk onNodeClick={onNodeClick} />);
    scrolled(100, 100);
    const node = screen.getByRole('button', { name: 'node' });

    fireEvent.pointerDown(node, { button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 70, clientY: 60 });
    fireEvent.pointerUp(window);
    fireEvent.click(node);

    expect([frame().scrollLeft, frame().scrollTop]).toEqual([80, 90]);
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it('reads a move under 4 px as a click, and does not pan', () => {
    const onNodeClick = vi.fn();
    render(<Desk onNodeClick={onNodeClick} />);
    scrolled(100, 100);
    const node = screen.getByRole('button', { name: 'node' });

    fireEvent.pointerDown(node, { button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 52, clientY: 51 });
    fireEvent.pointerUp(window);
    fireEvent.click(node);

    expect([frame().scrollLeft, frame().scrollTop]).toEqual([100, 100]);
    expect(onNodeClick).toHaveBeenCalledOnce();
  });

  it('steps the zoom on the wheel, with or without Ctrl, and keeps the point under the pointer, but not over a card or sideways', () => {
    render(<Desk />);
    scrolled(200, 100);

    fireEvent.wheel(frame(), { deltaY: -100, clientX: 300, clientY: 150 });

    expect(useDeskViewStore.getState().zoom).toBe(1.25);
    expect(frame().style.getPropertyValue('--desk-zoom')).toBe('1.25');
    // The plane point under the pointer was (500, 250 - TOP): at 125 % it is still under it.
    expect([frame().scrollLeft, frame().scrollTop]).toEqual([
      500 * 1.25 - 300,
      TOP + (250 - TOP) * 1.25 - 150,
    ]);

    fireEvent.wheel(frame(), { ctrlKey: true, deltaY: 100, clientX: 300, clientY: 150 });
    expect(useDeskViewStore.getState().zoom).toBe(1);

    // Over a card, and sideways, the wheel scrolls and does not zoom.
    fireEvent.wheel(screen.getByTestId('card'), { deltaY: -100 });
    fireEvent.wheel(frame(), { deltaX: 100, deltaY: 10 });
    expect(useDeskViewStore.getState().zoom).toBe(1);
  });

  it('scrolls a shown point to 55 % across and 30 % down', () => {
    render(<Desk />);
    fireEvent.click(screen.getByRole('button', { name: 'show' }));
    expect([frame().scrollLeft, frame().scrollTop]).toEqual([2000 - 550, TOP + 1000 - 180]);
  });

  it('renders no child of the frame on a zoom step', () => {
    render(<Desk />);
    expect(frame().style.getPropertyValue('--desk-zoom')).toBe('1');
    const renders = worldRendered.mock.calls.length;

    act(() => useDeskViewStore.getState().step(-1));
    act(() => useDeskViewStore.getState().step(-1));
    act(() => useDeskViewStore.getState().step(1));

    expect(frame().style.getPropertyValue('--desk-zoom')).toBe('0.8');
    expect(worldRendered).toHaveBeenCalledTimes(renders);
  });

  it('writes the zoom of the store on a frame that mounts after Fit, at the new fit', () => {
    frameSize = { width: 1002, height: 600 };
    act(() => useDeskViewStore.getState().fit());
    render(<Desk width={2340} />);
    expect(frame().style.getPropertyValue('--desk-zoom')).toBe(String(1000 / 2340));
  });

  it('fits the width at most 100 %, and a second Fit goes back to 100 %', () => {
    frameSize = { width: 1002, height: 600 };
    const { unmount } = render(<Desk width={2340} />);
    act(() => useDeskViewStore.getState().fit());
    expect(useDeskViewStore.getState().zoom).toBeCloseTo(1000 / 2340);
    act(() => useDeskViewStore.getState().fit());
    expect(useDeskViewStore.getState().zoom).toBe(1);
    unmount();

    // A world narrower than the frame does not grow past 100 %.
    render(<Desk width={600} />);
    act(() => useDeskViewStore.getState().fit());
    expect(useDeskViewStore.getState().zoom).toBe(1);
  });
});
