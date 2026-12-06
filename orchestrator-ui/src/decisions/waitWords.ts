import type { PendingRequest } from '../api/agents';

/** The wait kind, as the Decision's eyebrow and the waits row name it. */
export function waitWords(wait: { type: PendingRequest['type'] }): string {
  switch (wait.type) {
    case 'question':
      return 'Question';
    case 'permission_request':
      return 'Permission';
    case 'plan_review':
      return 'Plan review';
  }
}
