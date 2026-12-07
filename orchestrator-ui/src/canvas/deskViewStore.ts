import { create } from 'zustand';

/** The zoom steps of the desk graph, smallest first. */
export const ZOOM_STEPS = [0.35, 0.5, 0.65, 0.8, 1, 1.25] as const;

/** A point in the frame of the desk, in screen px from its top left. */
export interface FramePoint {
  x: number;
  y: number;
}

/**
 * The zoom of the desk graph. It is apart from the app store, and no graph
 * component reads it: `useDeskView` writes it to the frame as a CSS variable,
 * so a zoom change re-renders only the zoom tools.
 */
export interface DeskViewStore {
  zoom: number;
  /** The last zoom came from Fit, so a second Fit goes back to 100 %. */
  fitted: boolean;
  /** The zoom that fits the width of the world in the frame, at most 1. `useDeskView` sets it. */
  fitZoom: number;
  /**
   * The point of the frame that keeps its place in the world across the next
   * zoom change. Null keeps the centre of the frame.
   */
  anchor: FramePoint | null;
  setZoom(zoom: number, anchor?: FramePoint | null): void;
  /** One zoom step in (`1`) or out (`-1`). */
  step(direction: 1 | -1, anchor?: FramePoint | null): void;
  /** Fit the width, at most 100 %. A second Fit goes back to 100 %. */
  fit(): void;
  setFitZoom(zoom: number): void;
  reset(): void;
}

const INITIAL = { zoom: 1, fitted: false, fitZoom: 1, anchor: null };

/** The next step from `zoom` in `direction`, or `zoom` at the end of the steps. */
export function nextStep(zoom: number, direction: 1 | -1): number {
  const steps =
    direction === 1
      ? ZOOM_STEPS.filter((z) => z > zoom + 0.01)
      : ZOOM_STEPS.filter((z) => z < zoom - 0.01).reverse();
  return steps[0] ?? zoom;
}

export const useDeskViewStore = create<DeskViewStore>()((set, get) => ({
  ...INITIAL,
  setZoom: (zoom, anchor = null) => set({ zoom, fitted: false, anchor }),
  step: (direction, anchor = null) =>
    set({ zoom: nextStep(get().zoom, direction), fitted: false, anchor }),
  fit: () =>
    set(
      get().fitted
        ? { zoom: 1, fitted: false, anchor: null }
        : { zoom: get().fitZoom, fitted: true, anchor: null },
    ),
  // A fitted view stays fitted as the frame changes size.
  setFitZoom: (fitZoom) => set(get().fitted ? { fitZoom, zoom: fitZoom } : { fitZoom }),
  reset: () => set(INITIAL),
}));
