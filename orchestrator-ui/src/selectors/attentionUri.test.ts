import { describe, expect, it } from 'vitest';
import { makeAttention, makeLoginDetail, makeTask, worldWith } from '../fake/fixtures';
import type { Attention } from '../protocol/attention';
import { parseLinkUri, type LinkUri } from '../protocol/linkUri';
import { attentionUri } from './attentionUri';

const TASK_ID = 'north wind/NORT-7';
const world = worldWith({
  tasks: [makeTask({ id: TASK_ID, project: 'north wind', notebookId: 'NORT-7' })],
});

/** What the URI opens: the rule `item_uri` in the server's `push.py` holds. */
describe('attentionUri', () => {
  it.each<[string, Partial<Attention>, LinkUri]>([
    [
      'a document review opens its document',
      { kind: 'document_review', documentId: 'doc:1', taskId: TASK_ID },
      { kind: 'doc', documentId: 'doc:1' },
    ],
    [
      'an item of a task opens the task',
      { kind: 'question', taskId: TASK_ID },
      { kind: 'task', project: 'north wind', taskId: 'NORT-7' },
    ],
    [
      'a Server prompt with an owner agent opens its session, though it has a task',
      { kind: 'login', taskId: TASK_ID, agentId: 'ag 1', prompt: makeLoginDetail() },
      { kind: 'session', agentId: 'ag 1' },
    ],
    [
      'a Server prompt with no owner agent opens itself',
      {
        id: 'secret-unlock-1',
        kind: 'secret_unlock',
        taskId: null,
        agentId: null,
        prompt: { kind: 'secret_unlock', starts: [] },
      },
      { kind: 'prompt', promptId: 'secret-unlock-1' },
    ],
    [
      'a free agent opens its session',
      { kind: 'question', taskId: null, agentId: 'ag 1' },
      { kind: 'session', agentId: 'ag 1' },
    ],
    [
      'an item with nothing to open opens nothing',
      { taskId: 'gone/X-1', agentId: null },
      { kind: 'missing' },
    ],
  ])('%s', (_case, over, expected) => {
    expect(parseLinkUri(attentionUri(world, makeAttention(over)))).toEqual(expected);
  });
});
