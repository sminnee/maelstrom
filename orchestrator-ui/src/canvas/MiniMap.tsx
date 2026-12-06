import { useEffect, useState } from 'react';
import type { Packed } from './lanes';
import { scrollFrame } from './useDeskView';
import styles from './MiniMap.module.css';

/** The width of the small map, in px. */
const MAP_WIDTH = 150;

interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of the world the frame shows, in world px. */
function frameOf(el: HTMLElement, zoom: number, world: { width: number; height: number }): Frame {
  return {
    x: el.scrollLeft / zoom,
    y: el.scrollTop / zoom,
    width: Math.min(el.clientWidth / zoom, world.width),
    height: Math.min(el.clientHeight / zoom, world.height),
  };
}

/**
 * The small map of the desk graph: the lane lines, a dot for each live node
 * (Seal for an attention item), and a frame round the part of the graph in
 * view. A click on it moves the view there.
 */
export function MiniMap({
  packed,
  frame,
  zoom,
  headHeight,
}: {
  packed: Packed;
  /** The scroll container of the graph. */
  frame: HTMLElement | null;
  zoom: number;
  /** The zone heads sit above the plane, so the world is this much taller. */
  headHeight: number;
}) {
  const world = { width: packed.width, height: packed.height + headHeight };
  const [view, setView] = useState<Frame | null>(null);
  useEffect(() => {
    if (!frame) return;
    const follow = () => setView(frameOf(frame, zoom, world));
    follow();
    frame.addEventListener('scroll', follow, { passive: true });
    return () => frame.removeEventListener('scroll', follow);
    // The world size is two numbers: follow them, not the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, zoom, world.width, world.height]);

  const scale = MAP_WIDTH / world.width;
  const onClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!frame) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // The world point under the click goes to the centre of the frame.
    const x = (e.clientX - rect.left) / scale;
    const y = (e.clientY - rect.top) / scale;
    const left = x * zoom - frame.clientWidth / 2;
    const top = y * zoom - frame.clientHeight / 2;
    scrollFrame(frame, left, top, true);
  };

  return (
    <div className={styles.minimap} data-testid="minimap" data-no-pan="">
      <svg
        width={MAP_WIDTH}
        height={world.height * scale}
        viewBox={`0 0 ${world.width} ${world.height}`}
        role="img"
        aria-label="The whole desk, and the part in view"
        onClick={onClick}
      >
        <g transform={`translate(0 ${headHeight})`}>
          {packed.lanes.map((lane) => (
            <path
              key={lane.id}
              className={styles.lane}
              style={{ stroke: lane.colour }}
              d={lane.path}
            />
          ))}
          {packed.links.map((link) => (
            <path
              key={link.id}
              className={styles.link}
              style={{ stroke: link.colour }}
              d={link.path}
            />
          ))}
          {packed.stops.map(({ node, look, x, y }) =>
            look.prominence === 'card' ? (
              <circle
                key={node.id}
                className={look.waits === 'attention' ? styles.needs : styles.live}
                cx={x}
                cy={y}
                r={30}
              />
            ) : null,
          )}
        </g>
        {view && (
          <rect
            className={styles.frame}
            data-testid="minimap-frame"
            x={view.x}
            y={view.y}
            width={view.width}
            height={view.height}
          />
        )}
      </svg>
    </div>
  );
}
