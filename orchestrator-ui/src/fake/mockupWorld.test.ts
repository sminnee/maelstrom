import { describe, expect, it } from 'vitest';
import { buildModel } from '../../brand/mockups/kit.js';
import { projects, session, type MockZoneId } from '../../brand/mockups/desk-data.js';
import { changes, plan } from '../../brand/mockups/views-data.js';
import { documentOutline } from '../markdown/outline';
import { deskLanes } from '../canvas/lanes';
import { ZONES, type Zone } from '../protocol/progress';
import { noFilters } from '../selectors/filters';
import { deriveGraph } from '../selectors/graph';
import { SCENARIOS } from './scenarios';

/** The app's zone of each mockup zone. The mockup calls the todo zone "next". */
const ZONE_OF: Record<MockZoneId, Zone> = {
  queued: 'queued',
  next: 'todo',
  running: 'running',
  built: 'built',
  done: 'done',
};

describe('the mockup scenario', () => {
  const model = buildModel();
  const order = projects.map((p) => p.id);
  const { world, transcripts } = SCENARIOS.mockup.build();
  const lanes = deskLanes(deriveGraph(world, { filters: noFilters() }), order);

  it('draws the same count of nodes in each zone of each lane', () => {
    const count = (zones: Zone[]) =>
      Object.fromEntries(ZONES.map((z) => [z, zones.filter((x) => x === z).length]));
    const app = Object.fromEntries(
      lanes.map((l) => [l.id, count(l.nodes.map((n) => n.look.zone))]),
    );
    const mockup = Object.fromEntries(
      model.lanes.map((l) => [l.id, count(l.tasks.map((t) => ZONE_OF[t.zone]))]),
    );
    expect(app).toEqual(mockup);
  });

  it('lists the same closable worktrees in each lane', () => {
    const app = Object.fromEntries(
      lanes.map((l) => [l.id, l.closable.map((c) => c.worktree.nato).sort()]),
    );
    const mockup = Object.fromEntries(
      model.lanes.map((l) => [l.id, l.closable.map((w) => w.name).sort()]),
    );
    expect(app).toEqual(mockup);
  });

  it("gives the panel's task the session, the plan and the changes of the mockups", () => {
    const agent = world.agents[session.agent]!;
    expect(transcripts[agent.id]!.items).toHaveLength(session.transcript.length);
    const doc = Object.values(world.documents).find((d) => d.taskId === agent.taskId)!;
    // The mockup's outline ends with Referenced by, which the app draws below the body.
    expect(documentOutline(doc.markdown).map((h) => h.text)).toEqual(
      plan.outline.map(([text]) => text).filter((text) => text !== 'Referenced by'),
    );
    const diff = world.changes[agent.worktreeId]!.diffs.branch!;
    expect(diff.map((f) => f.path)).toEqual(
      changes.groups.flatMap((g) => g.files.map(([, path]) => path)),
    );
  });
});
