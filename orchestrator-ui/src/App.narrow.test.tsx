import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import {
  commandsSince,
  footBar,
  goToPlace,
  nodeState,
  nodeTab,
  openSheet,
  pickTab,
  screenHead,
  putAway,
  touchDrag,
} from './test/appHelpers';
import { renderApp, resizeTo } from './test/renderApp';
import { addPlan, clearWaits } from './fake/moves';

describe('the narrow layout', () => {
  /** The deck list's rows, in the order they are drawn. */
  const deckRows = () =>
    screen.queryAllByTestId('deck-row').map((r) => r.getAttribute('data-task-id'));
  const zoneTab = (name: RegExp) => screen.getByRole('tab', { name });

  it('draws the deck list in place of the canvas, and no panel', async () => {
    await renderApp({ viewport: 'narrow' });
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(screen.queryByTestId('panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tabs' })).toBeNull();
  });

  it('turns to the medium layout when the phone is rotated to landscape', async () => {
    await renderApp({ viewport: 'narrow' });
    // An iPhone in landscape.
    resizeTo(844);
    const bar = screen.getByTestId('top-bar');
    expect(bar).not.toHaveAttribute('data-narrow');
    // The tag that expands a node on the canvas, and the pane links of the wider layouts.
    expect(within(bar).getByTestId('attention-chip')).toHaveTextContent('3 need you');
    expect(within(bar).getByRole('navigation', { name: 'Views' })).toBeInTheDocument();
    // The narrow layout put the desk in list mode, and the medium layout keeps it there.
    expect(screen.getByRole('group', { name: 'Desk mode' })).toBeInTheDocument();
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
  });

  it('reads the PR number on a deck row, as the canvas node does', async () => {
    await renderApp({ viewport: 'narrow' });
    const row = screen.getByTestId('deck-list').querySelector('[data-task-id="NORT-12"]');
    expect(row).toHaveTextContent('118');
    // The chip carries its state in words here too, but not as a link: the
    // whole row is a link, and an anchor may not nest inside one.
    const chip = within(row as HTMLElement).getByLabelText('PR #118, CI running');
    expect(chip.tagName).not.toBe('A');
    expect(chip.closest('a')).toBe(row?.querySelector('a'));
  });

  it('opens on the running zone, and a task that finishes moves to the done tab', async () => {
    const { server } = await renderApp({ viewport: 'narrow' });
    expect(zoneTab(/^Running/)).toHaveAttribute('aria-selected', 'true');
    // NORT-9.1 is a todo that follows unfinished work, so it is queued.
    expect(deckRows()).not.toContain('NORT-9.1');
    await userEvent.click(zoneTab(/^Queued/));
    expect(deckRows()).toContain('NORT-9.1');

    // The seed keeps done work off the desk, so a zone only fills as work
    // finishes on it. With no agent to finalise, done is done at once.
    server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
      w.tasks['NORT-9.1'] = { ...w.tasks['NORT-9.1']!, status: 'merged', done: true };
    });
    await waitFor(() => expect(deckRows()).not.toContain('NORT-9.1'));

    await userEvent.click(zoneTab(/^Done/));
    expect(deckRows()).toContain('NORT-9.1');
  });

  it('turns a kanban path into the list, and switches between List and Graph', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({
      viewport: 'narrow',
      url: '/desk/kanban/task/NORT-12?zone=done',
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/desk/list/task/NORT-12'));
    expect(router.state.location.search).toBe('?zone=done');
    expect(router.state.historyAction).toBe('REPLACE');
    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('data-zone'))).toEqual([
      'queued',
      'todo',
      'running',
      'built',
      'done',
    ]);
    // A phone has no kanban: the switch holds List and Graph.
    const modes = within(screen.getByRole('group', { name: 'Desk mode' }));
    expect(modes.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'List',
      'Graph',
    ]);
    await user.click(modes.getByRole('button', { name: 'Graph' }));
    expect(router.state.location.pathname).toBe('/desk/graph');
    expect(screen.getByTestId('mobile-graph')).toBeInTheDocument();
    expect(screen.queryByTestId('deck-list')).toBeNull();
  });

  describe('the mobile graph', () => {
    const lane = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="mobile-graph"] [data-lane="${id}"]`)!;
    const stops = (id: string) => [
      ...lane(id).querySelectorAll<HTMLElement>('[data-testid="graph-stop"]'),
    ];

    it('draws each project as a line: its live nodes, three built nodes, then the counts', async () => {
      await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/desk/graph' });
      const lanes = [...screen.getByTestId('mobile-graph').querySelectorAll('section')];
      expect(lanes.map((l) => l.getAttribute('data-lane'))).toEqual([
        'askastro',
        'askastrowww',
        'aws-infra',
        'elastane',
        'maelstrom',
        'mathgame',
        'talkback',
      ]);
      // The live nodes as cards in rank order, the unanswered agent first. Then three quiet built
      // nodes, a clean-up first.
      expect(
        stops('askastro').map(
          (s) =>
            `${s.dataset.taskId} ${s.dataset.prominence}${s.hasAttribute('data-clean-up') ? ' clean-up' : ''}`,
        ),
      ).toEqual([
        'askastro/6tcg card',
        'askastro/bper.2 card clean-up',
        'askastro/mwyg.3 card',
        'askastro/uuev.1 card',
        'askastro/tx69 card',
        'askastro/hyuq card',
        'askastro/hyuq.1.9 card',
        'askastro/hyuq.1.10 card',
        'askastro/53yd.1 card',
        'askastro/vh2p.2026-12-02 card',
        'askastro/uio6 ink clean-up',
        'askastro/y1sd ink clean-up',
        'askastro/yo0w ink clean-up',
      ]);
      expect(within(lane('askastro')).getByTestId('lane-fold')).toHaveTextContent(
        '1 more built · 2 stopped · 8 next · 12 queued · 4 done',
      );
    });

    it('unfolds a lane to every node on a tap of its fold, and folds it on a second', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/desk/graph' });
      const fold = within(lane('askastro')).getByTestId('lane-fold');
      await user.click(fold);
      expect(fold).toHaveAttribute('aria-expanded', 'true');
      // 13 shown, then the 27 the fold counted.
      expect(stops('askastro')).toHaveLength(40);
      await user.click(fold);
      expect(stops('askastro')).toHaveLength(13);
    });

    it("opens a node's card on a tap", async () => {
      const user = userEvent.setup();
      const { router } = await renderApp({
        viewport: 'narrow',
        scenario: 'mockup',
        url: '/desk/graph',
      });
      await user.click(within(stops('talkback')[0]!).getByRole('link', { name: /Investigate/ }));
      expect(router.state.location.pathname).toBe('/desk/graph/task/talkback/q2b3');
    });
  });

  describe('Needs you', () => {
    const view = () => within(screen.getByTestId('needs-you'));
    const groups = () =>
      view()
        .queryAllByRole('region')
        .map((g) => g.getAttribute('aria-label'));
    const ids = (group: string) =>
      [...view().getByRole('region', { name: group }).querySelectorAll('[data-task-id]')].map((r) =>
        r.getAttribute('data-task-id'),
      );
    const card = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="needs-you"] [data-task-id="${id}"]`)!;

    it('lists the attention items, the unanswered agents, then the clean-up', async () => {
      await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/needs' });
      expect(groups()).toEqual(['Attention items', 'Unanswered agents', 'Clean-up']);
      expect(ids('Attention items')).toEqual(['maelstrom/dep9']);
      expect(ids('Unanswered agents')).toEqual(['askastro/6tcg', 'aws-infra/z6xe.2']);
      // Built, a clean-up flag, and no live agent.
      expect(ids('Clean-up')).toEqual(['askastro/uio6', 'askastro/y1sd', 'askastro/yo0w']);
    });

    it('opens a transcript stream for each unanswered agent only, not for an attention item', async () => {
      const { server } = await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/needs' });
      await waitFor(() => expect(server.sockets).toHaveLength(2));
      // The agents of askastro/6tcg and aws-infra/z6xe.2. The agent of maelstrom/dep9 waits on
      // an attention item, so its card opens no stream.
      expect(server.sockets.map((s) => s.agentId).sort()).toEqual(['ag000009', 'ag000086']);
    });

    it('makes the first Review the one primary button, and opens the document the wait is on', async () => {
      const user = userEvent.setup();
      const { router } = await renderApp({ viewport: 'narrow', scenario: 'asks', url: '/needs' });
      expect(groups()).toEqual(['Attention items']);
      expect(ids('Attention items')).toEqual(['NORT-7', 'NORT-9', 'MAEL-52']);
      const lead = (id: string) =>
        within(card(id)).getByRole('link', { name: 'Review' }).parentElement!.dataset.lead;
      expect(['NORT-7', 'NORT-9', 'MAEL-52'].map(lead)).toEqual(['primary', 'ghost', 'ghost']);

      // A wait with no document reviews in the session.
      expect(within(card('MAEL-52')).getByRole('link', { name: 'Review' })).toHaveAttribute(
        'href',
        '/needs?panel=session/b7d2e4a0',
      );
      await user.click(within(card('NORT-9')).getByRole('link', { name: 'Review' }));
      expect(router.state.location.search).toBe('?panel=document/doc-ask-plan');
    });

    it('sends a reply to the agent, and the card leaves when the agent works', async () => {
      const user = userEvent.setup();
      const { server } = await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/needs' });
      const agentId = Object.values(server.world.agents).find(
        (a) => a.taskId === 'askastro/6tcg' && a.state === 'idle',
      )!.id;
      const field = within(card('askastro/6tcg')).getByRole('textbox', { name: 'Reply to agent' });
      await user.type(field, 'The keys are in the vault.');
      await user.click(within(card('askastro/6tcg')).getByRole('button', { name: 'Send' }));
      await waitFor(() =>
        expect(server.requests.find((r) => r.path === `/api/agents/${agentId}/say`)?.body).toEqual({
          text: 'The keys are in the vault.',
        }),
      );

      act(() => {
        server.change({ kind: 'agent', ids: [agentId] }, (w) => {
          w.agents[agentId] = { ...w.agents[agentId]!, state: 'processing' };
        });
      });
      await waitFor(() => expect(ids('Unanswered agents')).toEqual(['aws-infra/z6xe.2']));
    });

    it("gives a clean-up row its node's first stage tool", async () => {
      const user = userEvent.setup();
      const { router } = await renderApp({ viewport: 'narrow', scenario: 'mockup', url: '/needs' });
      const row = card('askastro/y1sd');
      expect(row).toHaveTextContent('CI failed');
      await user.click(within(row).getByRole('link', { name: 'Open the session' }));
      expect(router.state.location.search).toMatch(/^\?panel=session\//);
    });
  });

  // Five tabs fit a phone only with short names; a screen reader still hears the full ones.
  it('shortens two tab names, and keeps each full name as its accessible name', async () => {
    await renderApp({ viewport: 'narrow', url: '/desk' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent?.replace(/\d+$/, ''))).toEqual([
      'Q',
      'Next',
      'Run',
      'Built',
      'Done',
    ]);
    expect(tabs.map((t) => t.getAttribute('aria-label')?.replace(/ \d+$/, ''))).toEqual([
      'Queued',
      'Next',
      'Running',
      'Built',
      'Done',
    ]);
  });

  it('opens on the zone the URL names, and a tab moves the location', async () => {
    const { router } = await renderApp({ viewport: 'narrow', url: '/desk?zone=done' });
    expect(zoneTab(/^Done/)).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(zoneTab(/^Running/));
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('PUSH');
  });

  it('names how much each zone holds, so a tab says what is behind it', async () => {
    await renderApp({ viewport: 'narrow' });
    // The seed puts six nodes in the running zone and none in done, which the
    // zone-membership test above pins by name.
    expect(zoneTab(/^Running/)).toHaveTextContent('6');
    expect(zoneTab(/^Done/)).toHaveTextContent('0');
  });

  it('says a zone is empty in its own words rather than showing nothing', async () => {
    const { server } = await renderApp({ viewport: 'narrow' });
    // Take every task off the desk, so the queued zone draws nothing.
    server.change({ kind: 'desk', ids: [] }, (w) => {
      w.desk = {};
    });
    await userEvent.click(zoneTab(/^Queued/));
    await waitFor(() => expect(screen.getByTestId('deck-empty')).toHaveTextContent(/waiting/i));
  });

  it('opens a node full-screen from its row, with the screen head and the node tabs, and Back returns', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Migrate to Postgres 16');
    expect(screen.queryByTestId('deck-list')).not.toBeInTheDocument();
    // The head replaces the top bar, and the screen has no foot bar.
    expect(screen.queryByTestId('top-bar')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Places' })).toBeNull();
    expect(screenHead().getByTestId('screen-title')).toHaveTextContent('Migrate to Postgres 16');
    expect(screenHead().getByText('bravo')).toBeInTheDocument();
    expect(
      within(screen.getByRole('tablist', { name: 'Node tabs' }))
        .getAllByRole('tab')
        .map((t) => t.textContent),
    ).toEqual(['Task', 'Session', 'Changes7']);
    expect(nodeTab('Task')).toHaveAttribute('aria-selected', 'true');
    // The dirty files of the worktree, on Changes.
    expect(nodeTab('Changes, 7 files')).toBeInTheDocument();

    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
    // The detail was pushed from the deck, so Back is the browser's Back: a later Back does not
    // reopen it.
    expect(router.state.historyAction).toBe('POP');
    expect(footBar().getByRole('link', { name: 'Desk' })).toBeInTheDocument();
  });

  it('replaces the screen from a node tab, and Back goes to the view', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    await user.click(nodeTab('Session'));
    expect(screen.getByTestId('session-tab')).toBeInTheDocument();
    expect(router.state.historyAction).toBe('REPLACE');
    expect(nodeTab('Session')).toHaveAttribute('aria-selected', 'true');
    await user.click(nodeTab(/^Changes/));
    expect(screen.getByTestId('changes-tab')).toBeInTheDocument();
    await user.click(nodeTab('Task'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Migrate to Postgres 16');

    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(await screen.findByTestId('deck-list')).toBeInTheDocument();
    expect(router.state.historyAction).toBe('POP');
  });

  it('opens a tab from the tab picker at the end of the node tabs', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    await pickTab(user, /^Changes/);
    expect(screen.getByTestId('changes-tab')).toBeInTheDocument();
    expect(nodeTab(/^Changes/)).toHaveAttribute('aria-selected', 'true');
  });

  it('adds a Plan tab for the plan, which opens the plan', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ viewport: 'narrow' });
    act(() => addPlan(server));
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('tablist', { name: 'Node tabs' }))
          .getAllByRole('tab')
          .map((t) => t.textContent),
      ).toEqual(['Task', 'Session', 'Plan', 'Changes7']),
    );
    await user.click(nodeTab('Plan'));
    expect(screen.getByTestId('document-tab')).toBeInTheDocument();
    expect(nodeTab('Plan')).toHaveAttribute('aria-selected', 'true');
  });

  it('gives a free agent an Agent tab for its detail, in place of Task', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow', url: '/desk/list?panel=session/f2c6a9d4' });
    expect(screen.getByTestId('session-tab')).toBeInTheDocument();
    const labels = within(screen.getByRole('tablist', { name: 'Node tabs' }))
      .getAllByRole('tab')
      .map((t) => t.textContent);
    expect(labels.slice(0, 2)).toEqual(['Agent', 'Session']);
    expect(nodeTab('Session')).toHaveAttribute('aria-selected', 'true');
    await user.click(nodeTab('Agent'));
    expect(nodeTab('Agent')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('session-tab')).not.toBeInTheDocument();
    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
  });

  it('draws the Stage tools once on a node detail, with no Task bar under it', async () => {
    await renderApp({ viewport: 'narrow' });
    await userEvent.click(screen.getByRole('link', { name: /Rotate auth tokens/ }));
    expect(screen.getAllByTestId('node-commands')).toHaveLength(1);
    // The node tabs and the side sheet hold what the Task bar holds on the panel.
    expect(screen.queryByTestId('task-bar')).toBeNull();
  });

  it('opens the About box from the lockup on the desk, and from More', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    const bar = within(screen.getByTestId('top-bar'));
    expect(bar.getByRole('heading', { level: 1, name: /maelstrom/ })).toBeInTheDocument();

    await user.click(bar.getByRole('button', { name: 'About maelstrom' }));
    expect(await screen.findByRole('dialog', { name: 'About maelstrom' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    // Off the desk the bar names the place, and About is in More.
    await goToPlace(user, 'Tasks');
    expect(bar.getByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument();
    expect(bar.queryByRole('button', { name: 'About maelstrom' })).toBeNull();
    await goToPlace(user, 'About');
    expect(await screen.findByRole('dialog', { name: 'About maelstrom' })).toBeInTheDocument();
  });

  it('goes to each place from the foot bar, and marks the place in front', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'narrow' });
    const placeOn = () =>
      footBar()
        .getAllByRole('link')
        .filter((a) => a.getAttribute('aria-current') === 'page')
        .map((a) => a.textContent);
    expect(placeOn()).toEqual(['Desk']);

    await goToPlace(user, 'Tasks');
    expect(screen.getByTestId('task-list')).toBeInTheDocument();
    expect(placeOn()).toEqual(['Tasks']);

    await goToPlace(user, 'Projects');
    expect(router.state.location.pathname).toBe('/projects');
    // A place in More marks More.
    expect(placeOn()).toEqual([]);
    expect(footBar().getByRole('button', { name: 'More' }).parentElement).toHaveAttribute(
      'data-on',
    );

    await goToPlace(user, 'Comms');
    expect(router.state.location.pathname).toBe('/comms');

    await goToPlace(user, 'Chat');
    expect(await screen.findByTestId('foreman-tab')).toBeInTheDocument();
    // A pushed screen has no foot bar.
    expect(screen.queryByRole('navigation', { name: 'Places' })).toBeNull();
  });

  it('opens the console from More', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await goToPlace(user, 'Console');
    expect(await screen.findByRole('region', { name: 'Console' })).toBeInTheDocument();
  });

  it('counts the waits on Needs you, and hides the count at 0', async () => {
    const user = userEvent.setup();
    const { server, router } = await renderApp({ viewport: 'narrow' });
    expect(footBar().getByTestId('needs-count')).toHaveTextContent('3');
    await goToPlace(user, 'Needs you');
    expect(router.state.location.pathname).toBe('/needs');

    act(() => clearWaits(server));
    await waitFor(() => expect(footBar().queryByTestId('needs-count')).toBeNull());
    expect(screen.getByTestId('needs-you')).toHaveTextContent('Nothing needs you.');
  });

  it('opens on the list: a path with no screen lands on the desk in list mode', async () => {
    const { router } = await renderApp({ viewport: 'narrow', url: '/' });
    expect(router.state.location.pathname).toBe('/desk/list');
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
  });

  it("opens the side sheet from More, with the worktree's actions in one menu", async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    const more = screenHead().getByRole('button', { name: 'More' });
    expect(more).toHaveAttribute('aria-expanded', 'false');

    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const sheet = within(screen.getByRole('dialog', { name: 'More' }));
    // Changes is the node tab, not a link in the sheet.
    expect(sheet.queryByRole('link', { name: /^Changes/ })).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'More actions' }));
    expect(sheet.getByRole('menuitem', { name: 'Sync' })).toBeInTheDocument();
    expect(sheet.getByRole('group', { name: 'Close' })).toBeInTheDocument();
    // New is in the foot bar of each view, not on a pushed screen.
    expect(sheet.queryByRole('button', { name: 'New' })).toBeNull();
  });

  it('draws the attention tag over a view only while something waits, and none on a pushed screen', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    expect(screen.queryByTestId('attention-chip')).toBeNull();
    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(screen.getByTestId('attention-chip')).toBeInTheDocument();
    act(() => clearWaits(server));
    await waitFor(() => expect(screen.queryByTestId('attention-chip')).toBeNull());
  });

  it('opens on the detail the URL names, and Back with nothing behind it goes to the deck', async () => {
    const { router } = await renderApp({ viewport: 'narrow', url: '/desk/task/NORT-9' });
    expect(screen.getByRole('dialog')).toHaveTextContent('Migrate to Postgres 16');
    await userEvent.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(router.state.location.pathname).toBe('/desk/list');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.getByTestId('deck-list')).toBeInTheDocument();
  });

  it('links each row to its card', async () => {
    await renderApp({ viewport: 'narrow' });
    expect(screen.getByRole('link', { name: /Migrate to Postgres 16/ })).toHaveAttribute(
      'href',
      '/desk/list/task/NORT-9',
    );
  });

  it('puts Stop and the facts in the status row, and the menus in the side sheet', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    await user.click(nodeTab('Session'));
    const tab = await screen.findByTestId('session-tab');
    const status = within(screen.getByTestId('session-status'));
    expect(status.getByText('NORT-9')).toBeInTheDocument();
    expect(status.getByTestId('session-state')).toBeInTheDocument();
    // The screen head names the worktree and the branch: the row does not repeat them.
    expect(screen.getByTestId('session-status')).not.toHaveTextContent('feat/db-migrate');
    expect(screen.getByTestId('session-status')).not.toHaveTextContent('northwind');
    expect(status.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(within(tab).queryByTestId('session-head')).toBeNull();
    expect(within(tab).getByRole('textbox', { name: 'Message to agent' })).toBeInTheDocument();

    const sheet = await openSheet(user);
    await user.click(sheet.getByRole('button', { name: 'More actions' }));
    expect(sheet.getByRole('menuitem', { name: 'Compact' })).toBeInTheDocument();
    expect(sheet.getByRole('menuitem', { name: /^Permission mode/ })).toBeInTheDocument();
    expect(sheet.getByRole('menuitem', { name: 'Sync' })).toBeInTheDocument();
    // The node detail carries the end-of-work control, so the session does not.
    expect(sheet.queryByRole('menuitem', { name: 'Dismiss' })).toBeNull();
  });

  it('shows the bare task id in the status row, where the wire id is qualified', async () => {
    await renderApp({
      viewport: 'narrow',
      scenario: 'mockup',
      url: '/desk/list/task/maelstrom/zcxi?panel=session/a7f3c210',
    });
    const status = await screen.findByTestId('session-status');
    expect(within(status).getByText('zcxi')).toBeInTheDocument();
    expect(status).not.toHaveTextContent('maelstrom/zcxi');
  });

  it('hides Stop while a Decision shows, with the last thing said alone, and folds a second wait', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ viewport: 'narrow' });
    // MAEL-52 waits on a question in the seed.
    await user.click(screen.getByRole('link', { name: /Shape the orchestrator UI/ }));
    await user.click(nodeTab('Session'));
    const tab = within(screen.getByTestId('session-tab'));
    expect(await tab.findByTestId('decision')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('session-status')).queryByRole('button', { name: 'Stop' }),
    ).toBeNull();
    // The message before the question, and not the Read call before that.
    expect(tab.getByTestId('decision')).toHaveTextContent('Two grouping defaults are plausible');
    expect(tab.getByTestId('decision')).not.toHaveTextContent('PRODUCT.md');

    // A second wait folds to one row under the first Decision.
    const agentId = 'b7d2e4a0';
    act(() => {
      server.append(agentId, {
        id: 'b7d2e4a0-more',
        ts: '',
        type: 'message',
        role: 'assistant',
        markdown: 'Branch first reads well for a solo user.',
      });
      server.append(agentId, {
        id: 'b7d2e4a0-perm',
        ts: '',
        type: 'permission_request',
        requestId: 'req-new',
        tool: 'Bash',
        input: { command: 'npm test' },
        description: 'Run the tests',
      });
      server.change({ kind: 'agent', ids: [agentId] }, (w) => {
        const a = w.agents[agentId]!;
        w.agents[agentId] = { ...a, pendingRequestIds: [...a.pendingRequestIds, 'req-new'] };
      });
    });
    await waitFor(() =>
      expect(tab.getByTestId('more-waits')).toHaveTextContent('1 more wait: Permission'),
    );
    expect(tab.getAllByTestId('decision')).toHaveLength(1);
    expect(tab.getByTestId('decision')).toHaveTextContent('Should the canvas group');
  });

  it('answers a waiting agent from the deck, so a checkpoint is clearable on a phone', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    // MAEL-52 waits on a question in the seed.
    await user.click(screen.getByRole('link', { name: /Shape the orchestrator UI/ }));
    const card = screen.getByRole('dialog');
    const prompt = await within(card).findByTestId('question-prompt');
    expect(card).toHaveTextContent('Before this');
    await user.click(within(prompt).getAllByRole('radio')[0]!);
    await user.click(within(prompt).getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(nodeState('MAEL-52')).not.toBe('needs-attention'));
  });

  it('takes the attention chip to the node that needs the user, oldest ask first', async () => {
    await renderApp({ viewport: 'narrow' });
    await userEvent.click(screen.getByTestId('attention-chip'));
    // NORT-7 waits on a plan review in the seed, and is the oldest open ask.
    expect(screen.getByRole('dialog')).toHaveTextContent('Plan the order export');
  });

  it('takes the attention chip to a free agent that waits on the user', async () => {
    const { server } = await renderApp({ viewport: 'narrow' });
    act(() => {
      server.change({ kind: 'attention', ids: ['att-free-plan'] }, (w) => {
        w.attention['att-free-plan'] = {
          id: 'att-free-plan',
          kind: 'plan_review',
          agentId: 'f2c6a9d4',
          taskId: null,
          documentId: null,
          requestId: 'req-free-plan',
          summary: 'Plan awaiting review',
          // Older than NORT-7's plan review, so it ranks first.
          raisedAt: '2000-01-01T00:00:00Z',
          clearedAt: null,
        };
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('attention-chip')).toHaveAttribute('data-count', '4'),
    );
    await userEvent.click(screen.getByTestId('attention-chip'));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('bravo · feat/task-index');
  });

  it('opens the deck on the zone of the task the chip goes to', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    // NORT-7 waits on a plan review, and its agent is running work.
    await user.click(screen.getByRole('tab', { name: /^Done/ }));
    await user.click(screen.getByTestId('attention-chip'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Plan the order export');
    // Back lands on a list that holds it, rather than the zone it was on.
    await user.click(screenHead().getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('tab', { name: /^Running/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('says when the agent host stopped answering, as the wider layouts do', async () => {
    await renderApp({ viewport: 'narrow', scenario: 'host-down' });
    expect(await screen.findByRole('status', { name: 'Agent host' })).toHaveTextContent(
      'Agent host unreachable since',
    );
  });

  describe('the Filters side sheet', () => {
    const filtersButton = () => screen.getByRole('button', { name: /^Filter/ });
    const sheet = () => within(screen.getByRole('dialog', { name: 'Filters' }));
    const sheetOpen = () => screen.queryByRole('dialog', { name: 'Filters' }) !== null;

    it('holds the Desk filters, which filter the deck behind it', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      expect(screen.queryByLabelText('Project')).toBeNull();
      expect(filtersButton()).toHaveAttribute('aria-expanded', 'false');

      await user.click(filtersButton());
      expect(filtersButton()).toHaveAttribute('aria-expanded', 'true');
      for (const label of ['Project', 'Branch', 'Agent status', 'Search'])
        expect(sheet().getByLabelText(label)).toBeInTheDocument();
      expect(sheet().queryByRole('button', { name: /^Status/ })).toBeNull();

      await user.type(sheet().getByLabelText('Search'), 'order export');
      await waitFor(() => expect(deckRows()).toEqual(['NORT-7']));
      expect(sheetOpen()).toBe(true);
    });

    it('counts the filters that narrow the view, so none is hidden', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      expect(filtersButton()).toHaveAccessibleName('Filter');
      await user.click(filtersButton());
      await user.selectOptions(sheet().getByLabelText('Project'), 'northwind');
      await user.selectOptions(sheet().getByLabelText('Agent status'), 'planned');
      expect(filtersButton()).toHaveAccessibleName('Filter · 2');
    });

    it('closes on its Close button, and on a tap on the backdrop', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      await user.click(filtersButton());
      // The bare cross leads the head row, where a sheet's close sits.
      const [first] = sheet().getAllByRole('button');
      expect(first).toHaveAccessibleName('Close');
      expect(first).toHaveTextContent('');
      await user.click(first!);
      expect(sheetOpen()).toBe(false);

      await user.click(filtersButton());
      // jsdom draws the box at 0×0, so any point is on the backdrop.
      const box = screen.getByRole('dialog', { name: 'Filters' });
      fireEvent.pointerDown(box, { clientX: 20, clientY: 20 });
      fireEvent.click(box, { clientX: 20, clientY: 20 });
      expect(sheetOpen()).toBe(false);
    });

    it('opens from the search tool with its Search field focused', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      await user.click(screen.getByRole('button', { name: 'Search' }));
      expect(sheet().getByLabelText('Search')).toHaveFocus();
    });

    it('keeps a search typed just before the sheet closes', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      await user.click(filtersButton());
      await user.type(sheet().getByLabelText('Search'), 'order export');
      await user.click(sheet().getByRole('button', { name: 'Close' }));
      expect(deckRows()).toEqual(['NORT-7']);
    });

    it('holds the Tasks filters on Tasks', async () => {
      const user = userEvent.setup();
      await renderApp({ viewport: 'narrow' });
      await goToPlace(user, 'Tasks');
      expect(screen.getByTestId('task-list')).toBeInTheDocument();
      expect(screen.queryByTestId('deck-list')).not.toBeInTheDocument();
      await user.click(filtersButton());
      expect(sheet().getByRole('button', { name: /^Status/ })).toBeInTheDocument();
      expect(sheet().getByLabelText('Search')).toBeInTheDocument();
      expect(sheet().queryByLabelText('Agent status')).toBeNull();
    });
  });

  it("pushes the agent's session from a task's state link, with no editor", async () => {
    await renderApp({ viewport: 'narrow' });
    await goToPlace(userEvent.setup(), 'Tasks');
    const row = screen.getByTestId('task-list').querySelector('[data-task-id="NORT-7"]');
    await userEvent.click(within(row as HTMLElement).getByRole('link', { name: 'Plan review' }));
    expect(await screen.findByTestId('session-tab')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('switches Tasks between Open and All from its tools row, which counts the rows', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'narrow' });
    await goToPlace(user, 'Tasks');
    const tools = within(screen.getByTestId('task-tools'));
    expect(tools.getByText('12 open tasks')).toBeInTheDocument();
    await user.click(tools.getByRole('radio', { name: 'All' }));
    expect(router.state.location.search).toContain('status=all');
    expect(tools.getByText('15 tasks')).toBeInTheDocument();
    expect(tools.queryByText('12 open tasks')).toBeNull();
  });

  it('opens a task from its row, and Back in its head closes it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp({ viewport: 'narrow' });
    await goToPlace(user, 'Tasks');
    await user.click(screen.getByRole('button', { name: 'Migrate to Postgres 16' }));
    const task = within(screen.getByTestId('open-task'));
    expect(
      task.getByRole('heading', { level: 2, name: 'Migrate to Postgres 16' }),
    ).toBeInTheDocument();
    expect(task.getByRole('button', { name: 'Previous task' })).toBeInTheDocument();
    await user.click(task.getByRole('button', { name: 'Back' }));
    expect(screen.queryByTestId('open-task')).toBeNull();
    expect(router.state.location.pathname).toBe('/tasks');
  });

  it('still starts new work from the foot bar, typing in the field it focused', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(footBar().getByRole('button', { name: 'New' }));
    const dialog = screen.getByRole('dialog', { name: 'New work' });
    // The focused textarea is the same element, never an overlay: iOS opens the
    // keyboard only for a focus that a tap made.
    const draft = within(dialog).getByRole('textbox', { name: 'What needs doing?' });
    await user.click(draft);
    await user.type(draft, 'Fix the export');
    expect(within(dialog).getByRole('textbox', { name: 'What needs doing?' })).toBe(draft);
    expect(draft).toHaveFocus();
    expect(draft).toHaveValue('Fix the export');
  });

  it('draws a task started from New work in the running zone while it launches', async () => {
    const user = userEvent.setup();
    const { server } = await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('button', { name: 'New' }));
    const dialog = screen.getByRole('dialog', { name: 'New work' });
    await user.type(
      within(dialog).getByRole('textbox', { name: 'What needs doing?' }),
      'Fix the export',
    );
    server.stepMs = 300;
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));

    // Its final cell, before an agent exists to put it there.
    expect(zoneTab(/^Running/)).toHaveAttribute('aria-selected', 'true');
    const id = () => Object.keys(server.world.tasks).find((t) => t.includes('/NEW-'));
    await waitFor(() => expect(deckRows()).toContain(id()));
    expect(
      screen.getByTestId('deck-list').querySelector(`[data-task-id="${id()}"]`),
    ).toHaveAttribute('data-operation', 'running');
    expect(Object.values(server.world.agents).some((a) => a.taskId === id())).toBe(false);
  });

  it('holds the usage reading on the bar, and the gate jobs behind its popout', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    const bar = within(screen.getByTestId('top-bar'));
    await user.click(bar.getByRole('button', { name: /limit|Usage/ }));
    await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Gate jobs' }));
    // The Gate jobs dialog still draws on a phone.
    expect(await screen.findByRole('dialog', { name: 'Gate jobs' })).toBeInTheDocument();
  });

  it('leaves Enter as a newline and sends from the button, as a soft keyboard needs', async () => {
    const user = userEvent.setup();
    await renderApp({ viewport: 'narrow' });
    await user.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
    await user.click(screen.getByRole('link', { name: 'Open the session' }));
    const input = await screen.findByRole('textbox', { name: 'Message to agent' });
    // Enter makes a newline: it does not send, and it does not clear the box.
    await user.type(input, 'one{Enter}two');
    expect(input).toHaveValue('one\ntwo');

    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('one two')).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  describe('a swipe on a deck row', () => {
    const row = (id: string) =>
      screen.getByTestId('deck-list').querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
    const sliding = (id: string) => row(id).querySelector<HTMLElement>('a')!;

    const reveal = (id: string) => within(row(id)).getByTestId('swipe-reveal');
    const drag = (el: HTMLElement, dx: number, dy = 0, { release = true } = {}) =>
      touchDrag(el, { from: { x: 300, y: 40 }, by: { x: dx, y: dy }, release });

    /** NORT-9.1 follows NORT-9, so it waits, and has no swipe. Let it start. */
    async function readyToLaunch() {
      const app = await renderApp({ viewport: 'narrow', url: '/desk?zone=queued' });
      expect(row('NORT-9.1')).not.toHaveAttribute('data-swipe');
      app.server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
        w.tasks['NORT-9.1'] = { ...w.tasks['NORT-9.1']!, actionable: true };
      });
      // An actionable task moves to the Next zone.
      await userEvent.click(zoneTab(/^Next/));
      await waitFor(() => expect(row('NORT-9.1')).toHaveAttribute('data-swipe', 'launch'));
      return app;
    }

    it('launches a to-do row dragged past 35% of its width', async () => {
      const { server } = await readyToLaunch();
      // A 400px row: the threshold is 140px.
      vi.spyOn(sliding('NORT-9.1'), 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ width: 400, height: 80 }),
      );
      const before = server.requests.length;
      drag(sliding('NORT-9.1'), -120);
      expect(reveal('NORT-9.1')).toHaveAttribute('data-armed', 'false');
      expect(commandsSince(server, before)).toEqual([]);
      drag(sliding('NORT-9.1'), -150);
      await waitFor(() =>
        expect(commandsSince(server, before)).toEqual(['POST /api/tasks/NORT-9.1/launch']),
      );
    });

    it('springs back, and sends nothing, on a release before the threshold', async () => {
      const { server } = await readyToLaunch();
      const before = server.requests.length;
      drag(sliding('NORT-9.1'), -50);
      expect(sliding('NORT-9.1').style.transform).toBe('');
      expect(reveal('NORT-9.1')).toHaveAttribute('data-armed', 'false');
      // A drag right uncovers nothing: the row only moves left.
      drag(sliding('NORT-9.1'), 100, 0, { release: false });
      expect(sliding('NORT-9.1').style.transform).toBe('');
      expect(commandsSince(server, before)).toEqual([]);
    });

    it('opens the row its whole width when the launch refuses, with the reason in the reveal', async () => {
      const { server } = await readyToLaunch();
      vi.spyOn(sliding('NORT-9.1'), 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ width: 400, height: 80 }),
      );
      server.refuse(/POST \/api\/tasks\/NORT-9.1\/launch$/, {
        status: 409,
        code: 'invalid',
        message: 'No free worktree',
      });
      drag(sliding('NORT-9.1'), -150);
      await waitFor(() => expect(reveal('NORT-9.1')).toHaveTextContent('No free worktree'));
      expect(reveal('NORT-9.1')).toHaveAttribute('data-armed', 'true');
      expect(sliding('NORT-9.1').style.transform).toBe('translateX(-400px)');
      // A second swipe while it shows sends nothing.
      const before = server.requests.length;
      drag(sliding('NORT-9.1'), -100);
      expect(commandsSince(server, before)).toEqual([]);
    });

    it('arms the reveal at the threshold with one haptic tick, and disarms going back', async () => {
      const vibrate = vi.fn();
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { vibrate }));
      try {
        await readyToLaunch();
        const armed = () => reveal('NORT-9.1');
        drag(sliding('NORT-9.1'), -50, 0, { release: false });
        expect(armed()).toHaveAttribute('data-armed', 'false');
        expect(sliding('NORT-9.1').style.transform).toBe('translateX(-50px)');
        fireEvent.pointerMove(sliding('NORT-9.1'), { pointerId: 1, clientX: 200, clientY: 40 });
        fireEvent.pointerMove(sliding('NORT-9.1'), { pointerId: 1, clientX: 190, clientY: 40 });
        expect(armed()).toHaveAttribute('data-armed', 'true');
        expect(vibrate).toHaveBeenCalledTimes(1);
        fireEvent.pointerMove(sliding('NORT-9.1'), { pointerId: 1, clientX: 260, clientY: 40 });
        expect(armed()).toHaveAttribute('data-armed', 'false');
        expect(vibrate).toHaveBeenCalledTimes(1);
        fireEvent.pointerCancel(sliding('NORT-9.1'), { pointerId: 1 });
        expect(sliding('NORT-9.1').style.transform).toBe('');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('dismisses a done row, even one whose task reads as actionable', async () => {
      const { server } = await renderApp({ viewport: 'narrow', url: '/desk?zone=done' });
      // Only a to-do row launches: the zone decides, not the flag.
      server.change({ kind: 'task', ids: ['NORT-9.1'] }, (w) => {
        w.tasks['NORT-9.1'] = {
          ...w.tasks['NORT-9.1']!,
          status: 'merged',
          done: true,
          actionable: true,
        };
      });
      await waitFor(() => expect(row('NORT-9.1')).toHaveAttribute('data-swipe', 'dismiss'));
      const before = server.requests.length;
      drag(sliding('NORT-9.1'), -100);
      await waitFor(() => expect(deckRows()).not.toContain('NORT-9.1'));
      expect(commandsSince(server, before)).toEqual(['DELETE /api/desk/task:NORT-9.1']);
    });

    it('dismisses an exited row with the chain the card runs, closing a worktree it is alone in', async () => {
      const { server } = await renderApp({ viewport: 'narrow' });
      server.change({ kind: 'agent', ids: ['a1f3c9e2'] }, (w) => {
        w.agents['a1f3c9e2'] = {
          ...w.agents['a1f3c9e2']!,
          state: 'exited',
          exitCode: 1,
          pendingRequestIds: [],
        };
      });
      await putAway(server, 'NORT-7.1');
      await waitFor(() => expect(nodeState('NORT-7')).toBe('exited'));
      expect(row('NORT-7')).toHaveAttribute('data-swipe', 'dismiss');
      const before = server.requests.length;
      drag(sliding('NORT-7'), -100);
      await waitFor(() => expect(deckRows()).not.toContain('NORT-7'));
      expect(commandsSince(server, before)).toEqual(['POST /api/desk/task:NORT-7/dismiss']);
    });

    it('gives a working row no swipe', async () => {
      await renderApp({ viewport: 'narrow' });
      const working = screen
        .getByTestId('deck-list')
        .querySelector<HTMLElement>('[data-testid="deck-row"][data-state="working"]')!;
      expect(working).not.toHaveAttribute('data-swipe');
      expect(within(working).queryByTestId('swipe-reveal')).toBeNull();
    });

    it('lets a vertical drag go, so the list scrolls', async () => {
      const { server } = await readyToLaunch();
      const before = server.requests.length;
      drag(sliding('NORT-9.1'), -100, 150);
      expect(sliding('NORT-9.1').style.transform).toBe('');
      expect(commandsSince(server, before)).toEqual([]);
    });

    it('does not open the node from the click that ends a swipe', async () => {
      const { router } = await readyToLaunch();
      const path = router.state.location.pathname;
      drag(sliding('NORT-9.1'), -50);
      fireEvent.click(sliding('NORT-9.1'));
      expect(router.state.location.pathname).toBe(path);
      // The next tap opens it.
      fireEvent.pointerDown(sliding('NORT-9.1'), { pointerId: 2, isPrimary: true });
      fireEvent.click(sliding('NORT-9.1'));
      expect(router.state.location.pathname).not.toBe(path);
    });
  });

  describe('a swipe on the side sheet', () => {
    const drag = (el: Element, x: number, dx: number, msPerStep?: number) =>
      touchDrag(el, { from: { x, y: 300 }, by: { x: dx }, msPerStep });
    const fromRightEdge = (
      dx: number,
      { dy = 0, pointerType }: { dy?: number; pointerType?: 'touch' | 'mouse' } = {},
    ) =>
      touchDrag(screen.getByTestId('edge-swipe'), {
        from: { x: window.innerWidth - 4, y: 300 },
        by: { x: dx, y: dy },
        pointerType,
      });
    const filters = () => screen.queryByRole('dialog', { name: 'Filters' });

    it('opens Filters on the deck list from a swipe in at the right edge', async () => {
      await renderApp({ viewport: 'narrow' });
      fromRightEdge(-60);
      expect(filters()).toBeInTheDocument();
    });

    it('opens More on a pushed screen from a swipe in at the right edge', async () => {
      await renderApp({ viewport: 'narrow' });
      await userEvent.click(screen.getByRole('link', { name: /Migrate to Postgres 16/ }));
      fromRightEdge(-60);
      expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument();
    });

    it('keeps the sheet shut on a short, a vertical or a mouse edge swipe', async () => {
      await renderApp({ viewport: 'narrow' });
      fromRightEdge(-20);
      expect(filters()).toBeNull();
      fromRightEdge(-60, { dy: 100 });
      expect(filters()).toBeNull();
      fromRightEdge(-60, { pointerType: 'mouse' });
      expect(filters()).toBeNull();
    });

    it('closes the sheet on a drag right past 30% of its width, and keeps it on less', async () => {
      await renderApp({ viewport: 'narrow' });
      fromRightEdge(-60);
      const sheet = filters()!;
      // A 360px sheet: the threshold is 108px.
      vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 30, width: 360, height: 800 }),
      );
      drag(sheet, 100, 100);
      expect(sheet.style.transform).toBe('');
      expect(filters()).toBe(sheet);

      drag(sheet, 100, 120);
      await waitFor(() => expect(filters()).toBeNull());
    });

    it('keeps the drag through a second finger lifting', async () => {
      await renderApp({ viewport: 'narrow' });
      fromRightEdge(-60);
      const sheet = filters()!;
      touchDrag(sheet, { from: { x: 100, y: 300 }, by: { x: 150 }, release: false });
      fireEvent.pointerDown(sheet, { pointerId: 2, pointerType: 'touch', isPrimary: false });
      fireEvent.pointerUp(sheet, { pointerId: 2, pointerType: 'touch', isPrimary: false });
      fireEvent.pointerUp(sheet, { pointerId: 1, pointerType: 'touch', clientX: 250 });
      await waitFor(() => expect(filters()).toBeNull());
    });

    it('closes the sheet on a fast flick short of the distance, and not on a slow drag', async () => {
      await renderApp({ viewport: 'narrow' });
      fromRightEdge(-60);
      const sheet = filters()!;
      drag(sheet, 100, 50);
      expect(filters()).toBe(sheet);
      // 10px every 5ms is 2px/ms.
      drag(sheet, 100, 50, 5);
      await waitFor(() => expect(filters()).toBeNull());
    });
  });
});
