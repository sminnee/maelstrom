import { useMemo } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { byId, type WorldView } from '../selectors/world';
import { useAgents } from './agents';
import { useAttention } from './attention';
import { useDesk } from './desk';
import { useDocuments } from './documents';
import { ApiError } from './http';
import { useOperations } from './operations';
import { useProjects } from './projects';
import { useTasks } from './tasks';
import { useWorktrees } from './worktrees';

const tables = new WeakMap<readonly unknown[], Record<string, unknown>>();
const EMPTY: Record<string, never> = {};

/** The table of a list, built once per server response and shared by every reader. */
function sharedById<T extends { id: string }>(items: readonly T[] | undefined): Record<string, T> {
  if (!items) return EMPTY;
  let table = tables.get(items) as Record<string, T> | undefined;
  if (!table) {
    table = byId(items);
    tables.set(items, table);
  }
  return table;
}

export type WorldStatus = 'loading' | 'error' | 'ready';

export interface WorldRead {
  world: WorldView;
  /** `ready` once every required table has data; a later refetch failure keeps the data. */
  status: WorldStatus;
  errors: ApiError[];
  retry: () => void;
}

/**
 * The world, composed from the eight list queries. Each table is built once
 * per response, and every reader gets that one table. TanStack keeps a
 * response's identity across a refetch that changed nothing, so an unchanged
 * world is the same object and nothing under it re-renders.
 *
 * `ready` needs the six tables the canvas draws from. Documents are the
 * seventh, and operations the eighth: a lane can draw without them.
 */
export function useWorld(): WorldRead {
  const projects = useProjects();
  const worktrees = useWorktrees();
  const tasks = useTasks();
  const agents = useAgents();
  const attention = useAttention();
  const desk = useDesk();
  const documents = useDocuments();
  const operations = useOperations();

  const projectTable = sharedById(projects.data?.projects);
  const worktreeTable = sharedById(worktrees.data?.worktrees);
  const taskTable = sharedById(tasks.data?.tasks);
  const agentTable = sharedById(agents.data?.agents);
  const attentionTable = sharedById(attention.data?.attention);
  const deskTable = sharedById(desk.data?.desk);
  const documentTable = sharedById(documents.data?.documents);
  const operationTable = sharedById(operations.data?.operations);

  const world = useMemo<WorldView>(
    () => ({
      projects: projectTable,
      worktrees: worktreeTable,
      tasks: taskTable,
      agents: agentTable,
      attention: attentionTable,
      desk: deskTable,
      documents: documentTable,
      operations: operationTable,
    }),
    [
      projectTable,
      worktreeTable,
      taskTable,
      agentTable,
      attentionTable,
      deskTable,
      documentTable,
      operationTable,
    ],
  );

  const required: UseQueryResult[] = [projects, worktrees, tasks, agents, attention, desk];
  const status: WorldStatus = required.every((q) => q.data !== undefined)
    ? 'ready'
    : required.some((q) => q.isError)
      ? 'error'
      : 'loading';
  // Only the tables that block the render: a documents failure never does.
  const errors = required.map((q) => q.error).filter((e): e is ApiError => e instanceof ApiError);
  const retry = () => {
    for (const q of [...required, documents]) if (q.isError) void q.refetch();
  };

  return { world, status, errors, retry };
}
