import type { WorldView } from './world';

/** The number of lane colours. The sixth project starts again, with a dashed line. */
const LANE_COLOURS = 5;

/** The look of a lane: its colour, from its place among all the projects. */
export interface LaneColour {
  /** `--lane-1` to `--lane-5`. */
  colour: string;
  dashed: boolean;
  /** The name sits inside the lane block on Lamp and Spray only. */
  labelOnColour: boolean;
}

/** The colour of the project at `index` among all the projects. A filter does not change it. */
export function laneColour(index: number): LaneColour {
  const place = index % LANE_COLOURS;
  return {
    colour: `var(--lane-${place + 1})`,
    dashed: index >= LANE_COLOURS,
    labelOnColour: place === 1 || place === 4,
  };
}

/**
 * Every project id, in the order that gives each its lane colour. A filter
 * does not change it, so a project keeps its colour.
 */
export function projectOrder(world: Pick<WorldView, 'projects'>): string[] {
  return Object.keys(world.projects).sort();
}

/**
 * The lane colour of `project`. A project with no place, such as a free agent's '', comes after
 * every project.
 */
export function projectLaneColour(order: readonly string[], project: string): LaneColour {
  const index = order.indexOf(project);
  return laneColour(index < 0 ? order.length : index);
}
