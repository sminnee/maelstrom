import { describe, expect, it } from 'vitest';
import { makeDocument, worldWith } from '../fake/fixtures';
import { documentLabel, documentMenuLabels, linksByFragment, nodeDocuments } from './documents';

describe('linksByFragment', () => {
  it('lists the whole document first, then each fragment in heading order', () => {
    const links = [
      { taskId: 'p/T-3', fragment: 'install' },
      { taskId: 'p/T-1', fragment: 'set-up' },
      { taskId: 'p/T-2', fragment: '' },
      { taskId: 'p/T-4', fragment: 'set-up' },
    ];
    expect(linksByFragment(links, ['set-up', 'install'])).toEqual([
      { fragment: '', taskIds: ['p/T-2'] },
      { fragment: 'set-up', taskIds: ['p/T-1', 'p/T-4'] },
      { fragment: 'install', taskIds: ['p/T-3'] },
    ]);
  });

  it('keeps a link to a fragment the latest version dropped, after the rest', () => {
    const links = [
      { taskId: 'p/T-1', fragment: 'gone' },
      { taskId: 'p/T-2', fragment: 'set-up' },
    ];
    expect(linksByFragment(links, ['set-up'])).toEqual([
      { fragment: 'set-up', taskIds: ['p/T-2'] },
      { fragment: 'gone', taskIds: ['p/T-1'] },
    ]);
  });

  it('is empty with no link', () => {
    expect(linksByFragment([], ['set-up'])).toEqual([]);
  });
});

describe('nodeDocuments', () => {
  const group = { id: 'grp-tasks', title: 'Tasks' };
  const world = worldWith({
    documents: [
      // A review group of two, tagged in reverse order: the group order wins.
      makeDocument({ id: 'task-2', title: 'Task 2', group: { ...group, position: 1 } }),
      makeDocument({ id: 'notes', title: 'Notes', status: 'draft' }),
      makeDocument({ id: 'task-1', title: 'Task 1', group: { ...group, position: 0 } }),
      makeDocument({ id: 'old', title: 'Old', archived: true }),
      makeDocument({
        id: 'spec',
        title: 'Spec',
        taskId: 'NORT-9',
        agentId: 'agent-9',
        links: [{ taskId: 'NORT-7', fragment: 'api' }],
      }),
      // A free agent's own document.
      makeDocument({ id: 'scan', title: 'Scan', taskId: '', agentId: 'free' }),
    ],
  });
  const read = (docs: ReturnType<typeof nodeDocuments>) =>
    docs.map((d) => [documentLabel(d), d.linked, d.fragment]);

  it("lists a task's owned documents by review group, then each link at its heading, with no archived one", () => {
    expect(read(nodeDocuments(world, 'NORT-7', null))).toEqual([
      ['Task 1 v1 · awaiting review', false, undefined],
      ['Task 2 v1 · awaiting review', false, undefined],
      ['Notes v1 · draft', false, undefined],
      ['Spec #api v1 · awaiting review', true, 'api'],
    ]);
  });

  it("lists a free agent's own documents, and no links", () => {
    expect(read(nodeDocuments(world, null, 'free'))).toEqual([
      ['Scan v1 · awaiting review', false, undefined],
    ]);
  });
});

describe('documentMenuLabels', () => {
  const card = (over: Parameters<typeof makeDocument>[0]) => {
    const doc = makeDocument(over);
    return { doc, title: doc.title, linked: false };
  };

  it('names a document by its kind and version', () => {
    expect(
      documentMenuLabels([card({ id: 'p', kind: 'plan', version: 3, title: 'A long plan' })]),
    ).toEqual(['Plan · v3']);
  });

  it('adds the title to two documents of one kind and version, so they stay apart', () => {
    expect(
      documentMenuLabels([
        card({ id: 't1', kind: 'tasks', title: 'Task 1' }),
        card({ id: 't2', kind: 'tasks', title: 'Task 2' }),
        card({ id: 'p', kind: 'plan' }),
      ]),
    ).toEqual(['Task set · v1 · Task 1', 'Task set · v1 · Task 2', 'Plan · v1']);
  });

  it('adds the document id to two documents of one title, so they still stay apart', () => {
    expect(
      documentMenuLabels([
        card({ id: 't1', kind: 'tasks', title: 'Tasks' }),
        card({ id: 't2', kind: 'tasks', title: 'Tasks' }),
      ]),
    ).toEqual(['Task set · v1 · Tasks · t1', 'Task set · v1 · Tasks · t2']);
  });
});
