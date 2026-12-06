import styles from './AboutBox.module.css';

const WIDTH = 96;
const HEIGHT = 28;
/** The room the line keeps from the box's top and foot, so its stroke is not cut. */
const PAD = 1.5;

/**
 * An Ink line of `points` in a 96 × 28 box: no axis, no fill. Each point is a place on the
 * time axis, 0 to 1, and a value, 0 to 1.
 */
export function Sparkline({ points, label }: { points: [number, number][]; label: string }) {
  const at = points.map(
    ([x, v]) =>
      `${(x * WIDTH).toFixed(1)},${(HEIGHT - PAD - Math.min(Math.max(v, 0), 1) * (HEIGHT - 2 * PAD)).toFixed(1)}`,
  );
  return (
    <svg
      className={styles.spark}
      width={WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={label}
    >
      <polyline points={at.join(' ')} />
    </svg>
  );
}
