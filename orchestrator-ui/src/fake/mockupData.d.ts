// The types of the mockup data in `brand/mockups/`. The mockups are plain JS, so the app
// types them here. Only the fields that `mockupWorld.ts` and its test read are typed.

declare module '*/mockups/desk-data.js' {
  export type MockZoneId = 'queued' | 'next' | 'running' | 'built' | 'done';
  export type MockState =
    'queued' | 'working' | 'stopped' | 'attention' | 'unanswered' | 'built' | 'done';

  export interface MockProject {
    id: string;
    closed: number;
  }

  export interface MockWorktree {
    /** `<project>/<name>`, or `<project>/<host>:<name>` on a remote host. */
    key: string;
    project: string;
    name: string;
    /** Null for a detached worktree. */
    branch: string | null;
    host?: string;
    /** The PR number and its state: open, ci-running, merged or conflict. */
    pr?: [number, 'open' | 'ci-running' | 'merged' | 'conflict'];
    ahead?: number;
    dirty?: number;
  }

  export interface MockTask {
    project: string;
    id: string;
    zone: MockZoneId;
    state: MockState;
    title: string;
    /** A worktree key, or null. */
    worktree: string | null;
    /** A Comm codename, or null. */
    comm: string | null;
    follows?: string;
    phase?: 'shape' | 'plan' | 'build' | 'land' | 'chat';
    trouble?: 'Conflict' | 'CI failed';
    note?: string;
    wait?: string;
    since?: string;
    free?: boolean;
  }

  export const zones: { id: MockZoneId; label: string }[];
  export const projects: MockProject[];
  export const worktrees: MockWorktree[];
  export const tasks: MockTask[];
  export const readings: { usage: string; detail: string };
  /** A transcript entry of the session in the panel. */
  export type MockEntry =
    | { kind: 'user' | 'low' | 'high' | 'note'; text: string }
    | { kind: 'tool'; cmd: string; result: string; failed?: boolean }
    | { kind: 'doc'; name: string; meta: string }
    | { kind: 'code' | 'diff'; file: string; lines: [string, string][] }
    | { kind: 'link'; title: string; id: string };

  /** The Decision of the second session state: the wait, what the agent said, and the prompt. */
  export interface MockDecision {
    wait: string;
    said: string[];
    prompt: string;
    later: string;
    more: string[];
    note: string;
  }

  export const session: {
    task: string;
    agent: string;
    transcript: MockEntry[];
    decision: MockDecision;
  };
}

declare module '*/mockups/kit.js' {
  import type { MockTask, MockWorktree, MockProject } from '*/mockups/desk-data.js';

  export interface MockLane extends MockProject {
    tasks: MockTask[];
    closable: MockWorktree[];
  }

  export function buildModel(sessionState?: string): {
    all: MockTask[];
    lanes: MockLane[];
    onDesk: MockTask[];
  };
}

declare module '*/mockups/views-data.js' {
  /** The About box: the release, and each host with its CPU load, in percent, oldest first. */
  export const about: {
    version: string;
    release: string;
    channel: string;
    hosts: { name: string; role: string; state: string; version: string; load: number[] }[];
  };

  /** A block of the plan: [kind, ...content]. */
  export type MockBlock =
    | ['h2' | 'h3' | 'p' | 'quote', string]
    | ['ul', string[]]
    | ['table', string[], string[][]]
    | ['code', string, string[]];

  export const plan: {
    title: string;
    task: string;
    version: number;
    blocks: MockBlock[];
    /** [heading, depth, in view]. */
    outline: [string, number, boolean?][];
  };

  /** A diff row: [kind, old line, new line, text], or a gap or a hunk with its words. */
  export type MockRow = [string, ...(string | number)[]];

  export interface MockCard {
    status: 'A' | 'M' | 'D';
    path: string;
    added?: number;
    removed?: number;
    pinned?: boolean;
    rows: MockRow[];
  }

  export const changes: {
    branch: string;
    /** [sha, subject], newest first. */
    commits: [string, string][];
    groups: { name: string; files: ['A' | 'M' | 'D', string, number, number][] }[];
    cards: MockCard[];
  };
}
