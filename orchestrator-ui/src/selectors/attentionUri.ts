import type { Attention } from '../protocol/attention';
import { formatLinkUri } from '../protocol/linkUri';
import type { WorldView } from './world';

/**
 * The link URI an **Attention item** opens: the document of a document review; for a
 * **Server prompt**, its owner agent's session, else the prompt itself; else the item's task,
 * else its agent's session. `''` when the world holds none of them.
 *
 * `item_uri` in the server's `push.py` holds the same rule for a **Push notification**.
 */
export function attentionUri(world: WorldView, item: Attention): string {
  if (item.kind === 'document_review' && item.documentId) {
    return formatLinkUri('doc', item.documentId);
  }
  if (item.prompt) {
    return item.agentId ? formatLinkUri('session', item.agentId) : formatLinkUri('prompt', item.id);
  }
  const task = item.taskId ? world.tasks[item.taskId] : undefined;
  if (task) {
    return formatLinkUri('task', task.project, task.notebookId);
  }
  return item.agentId ? formatLinkUri('session', item.agentId) : '';
}
