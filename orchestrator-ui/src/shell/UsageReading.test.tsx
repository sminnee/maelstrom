import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { makeAgent, worldWith } from '../fake/fixtures';
import { createFakeServer } from '../fake/fakeServer';
import { MemoryNav } from '../nav/MemoryNav';
import { UsageReading } from './UsageReading';

/** `UsageReading` in a `Profiler`, with one working agent. */
async function renderReading() {
  const server = createFakeServer({
    world: worldWith({ agents: [makeAgent({ id: 'ag1', state: 'processing' })] }),
  });
  let commits = 0;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider api={server.api} queryClient={queryClient}>
      <MemoryNav>
        <Profiler id="reading" onRender={() => commits++}>
          <UsageReading />
        </Profiler>
      </MemoryNav>
    </ApiProvider>,
  );
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  /** Change the world on the server, read every list again, and give the commits since. */
  const change = async (mutate: () => void) => {
    const before = commits;
    mutate();
    await act(async () => {
      await queryClient.refetchQueries();
    });
    return commits - before;
  };
  return { server, change };
}

describe('UsageReading', () => {
  it("does not commit when a working agent's last message changes", async () => {
    const { server, change } = await renderReading();
    expect(
      await change(() => {
        server.world.agents['ag1']!.lastMessage = 'Reading the tests.';
      }),
    ).toBe(0);
  });

  it('commits when an agent stops working', async () => {
    const { server, change } = await renderReading();
    expect(
      await change(() => {
        server.world.agents['ag1']!.state = 'idle';
      }),
    ).toBeGreaterThan(0);
  });
});
