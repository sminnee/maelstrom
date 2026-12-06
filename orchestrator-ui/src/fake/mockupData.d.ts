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
    /** The PR number and its state: open, merged or conflict. */
    pr?: [number, 'open' | 'merged' | 'conflict'];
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
  export const session: { task: string; agent: string };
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
