import { describe, expect, it } from 'vitest';
import { makeWorktree } from '../fake/fixtures';
import type { SecretRow } from '../api/secrets';
import { missingSecrets } from './secrets';

const row = (name: string, project: string | null): SecretRow => ({
  name,
  project,
  setAt: '2026-09-01T00:00:00Z',
});

describe('missingSecrets', () => {
  const worktree = makeWorktree({
    project: 'northwind',
    env: {
      state: 'stopped',
      services: [],
      secrets: [
        { name: 'API_KEY', services: ['web'], optional: false },
        { name: 'SHARED', services: ['web'], optional: false },
        { name: 'TOKEN', services: ['ladle'], optional: true },
      ],
    },
  });

  it('names each declared secret that neither the project nor the global scope has', () => {
    const rows = [row('API_KEY', 'northwind'), row('SHARED', null), row('TOKEN', 'tailspin')];
    expect(missingSecrets(worktree, rows).map((s) => s.name)).toEqual(['TOKEN']);
  });

  it('names none for a worktree whose row has no secrets', () => {
    const old = makeWorktree({ env: { state: 'stopped', services: [] } });
    expect(missingSecrets(old, [])).toEqual([]);
  });
});
