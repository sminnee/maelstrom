import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useWorld } from '../api/useWorld';
import { useOwnHost } from '../api/host';
import { deskLanes, rank, type DeskLane } from '../canvas/lanes';
import { LaneHead } from '../canvas/LaneHead';
import { NodeText } from '../canvas/NodeText';
import type { NodeLook } from '../canvas/nodeLook';
import { projectOrder } from '../selectors/laneColour';
import textStyles from '../canvas/NodeText.module.css';
import { cardOf } from '../nav/useCard';
import { toHref, withLoc } from '../nav/location';
import { useLinkState, useLoc } from '../nav/useNav';
import type { Zone } from '../protocol/progress';
import { cardPr } from '../selectors/cardPr';
import { deriveGraph, nodeTitle, type GraphNode } from '../selectors/graph';
import { Icon } from '../ui/Icon';
import { NodeIcon } from '../ui/NodeIcon';
import { PrRef } from '../ui/meta/PrRef';
import styles from './MobileGraph.module.css';

/** How many built nodes a folded lane shows. */
const BUILT_SHOWN = 3;

type Stop = { node: GraphNode; look: NodeLook };

/** The folded zones, in the order the fold line counts them, with the word of each. */
const FOLDED: { zone: Zone; word: string }[] = [
  { zone: 'running', word: 'stopped' },
  { zone: 'todo', word: 'next' },
  { zone: 'queued', word: 'queued' },
  { zone: 'done', word: 'done' },
];

/** A lane split for the mobile graph: the stops it shows folded, and the words of the fold. */
function foldLane(lane: Pick<DeskLane, 'nodes'>): {
  shown: Stop[];
  every: Stop[];
  fold: string[];
} {
  const live = lane.nodes.filter((s) => s.look.prominence === 'card');
  live.sort((a, b) => rank(a) - rank(b));
  const quiet = lane.nodes.filter((s) => s.look.prominence !== 'card');
  // The built nodes with a clean-up flag first: they ask for the user's hand.
  const built = quiet.filter((s) => s.look.zone === 'built');
  built.sort((a, b) => Number(!a.look.cleanUp) - Number(!b.look.cleanUp));
  const rest = FOLDED.map(({ zone, word }) => ({
    word,
    stops: quiet.filter((s) => s.look.zone === zone),
  }));
  const moreBuilt = built.length - BUILT_SHOWN;
  const fold = [
    moreBuilt > 0 ? `${moreBuilt} more built` : '',
    ...rest.map(({ word, stops }) => (stops.length ? `${stops.length} ${word}` : '')),
  ].filter(Boolean);
  return {
    shown: [...live, ...built.slice(0, BUILT_SHOWN)],
    every: [...live, ...built, ...rest.flatMap((r) => r.stops)],
    fold,
  };
}

/**
 * The **Mobile graph**: the desk's graph mode on a phone. Each project is one line down the
 * screen in its lane colour, under its lane head. On it: the live nodes as cards in rank order,
 * then up to three built nodes, clean-up first, then one fold line of counts. A tap on the fold
 * shows every node of the lane; a second tap folds it. A tap on a node opens its card.
 */
export function MobileGraph() {
  const { world } = useWorld();
  const loc = useLoc();
  const { filters } = loc;
  const lanes = useMemo(
    () =>
      deskLanes(deriveGraph(world, { filters }), projectOrder(world)).filter(
        (lane) => lane.nodes.length > 0,
      ),
    [world, filters],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const href = (node: GraphNode) => toHref(withLoc(loc, { card: cardOf(node) }));
  if (lanes.length === 0) {
    return (
      <p className={styles.empty} data-testid="mobile-graph">
        Nothing on the desk.
      </p>
    );
  }
  return (
    <div className={styles.graph} data-testid="mobile-graph">
      {lanes.map((lane) => {
        const { shown, every, fold } = foldLane(lane);
        const unfolded = open.has(lane.id);
        return (
          <section
            key={lane.id}
            className={styles.lane}
            aria-label={lane.label}
            data-lane={lane.id}
            data-dashed={lane.dashed || undefined}
            style={{ '--lane': lane.colour } as React.CSSProperties}
          >
            <h3 className={styles.head}>
              <LaneHead lane={lane} />
            </h3>
            <div className={styles.stops}>
              {(unfolded ? every : shown).map((stop) => (
                <GraphStop key={stop.node.id} {...stop} to={href(stop.node)} />
              ))}
              {fold.length > 0 && (
                <button
                  type="button"
                  className={`bareButton ${styles.fold}`}
                  aria-expanded={unfolded}
                  data-testid="lane-fold"
                  onClick={() => toggle(lane.id)}
                >
                  {unfolded ? 'Fold' : fold.join(' · ')}
                  <Icon name={unfolded ? 'down' : 'chevron'} size={14} />
                </button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** One node on the line: a card when live, else a quiet title, with its PR when built. */
function GraphStop({ node, look, to }: Stop & { to: string }) {
  const linkState = useLinkState();
  const title = nodeTitle(node, useOwnHost().idPrefix);
  const live = look.prominence === 'card';
  const pr = !live && look.built ? cardPr(node) : undefined;
  return (
    <div
      className={styles.stop}
      data-testid="graph-stop"
      data-task-id={node.id}
      data-live={live || undefined}
      data-prominence={look.prominence}
      data-clean-up={look.cleanUp}
    >
      {/* The link covers the stop, so a tap anywhere opens it. A PR link sits over it. */}
      <Link to={to} state={linkState} className={styles.open} aria-label={title} />
      <NodeIcon
        state={look.mark}
        built={look.built}
        waits={look.waits}
        size={live ? 20 : 14}
        decorative
      />
      <div
        className={live ? `${textStyles.card} ${styles.text}` : styles.text}
        data-waits={look.waits}
      >
        <NodeText node={node} look={look} interactive={false} />
      </div>
      {pr && <PrRef pr={pr} className={styles.pr} />}
    </div>
  );
}
