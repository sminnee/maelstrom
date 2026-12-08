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

/**
 * What a wait asks, in its own words: the first question, the permission's description, or
 * the plan's title. The Answer-later row puts it beside the wait kind, so both name one wait.
 */
export function waitText(wait: PendingRequest, planTitle?: string): string {
  switch (wait.type) {
    case 'question':
      return wait.questions[0]?.question ?? '';
    case 'permission_request':
      return wait.description || wait.tool;
    case 'plan_review':
      return planTitle ?? '';
  }
}
