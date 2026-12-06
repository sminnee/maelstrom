import { useGateJobs } from '../api/gateJobs';
import { useHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { agentCounts, usageChip, usageFor, type UsageKey } from '../selectors/usage';
import { useAppStore } from '../store/store';
import { Reading, type ReadingAction, type ReadingGroup, type ReadingLine } from '../ui/Reading';
import { useNow } from '../ui/useNow';
import { isRunning } from './GatesDialog';

const WINDOWS: { key: UsageKey; label: string }[] = [
  { key: 'sevenDay', label: 'Week' },
  { key: 'fiveHour', label: '5 h window' },
];

/**
 * The top bar's one reading: the usage of the week of the Claude account, the reading the
 * user watches most. Its popout reads the 5 h window, the GPT account, the agents and the
 * gates, and opens the Budget chart and the gate jobs.
 *
 * It reads the clock through `useNow` because pace moves on its own: no event comes while
 * the desk is quiet, but the budget by now still grows, and the window still resets.
 */
export function UsageReading() {
  const host = useHost().data?.host ?? undefined;
  const now = useNow();
  const { world } = useWorld();
  const jobs = useGateJobs().data?.gateJobs ?? [];
  const openUsage = useAppStore((s) => s.openUsage);
  const openGates = useAppStore((s) => s.openGates);

  /** One account's lines. A window with no reading has no line: `0%` would claim a budget. */
  const lines = (account: string): ReadingLine[] =>
    WINDOWS.flatMap(({ key, label }) => {
      const chip = usageChip(usageFor(host, account), key, now, account);
      return chip
        ? [{ label, value: chip.percent, title: chip.title, tone: chip.tone, stale: chip.stale }]
        : [];
    });
  const claude = lines('');
  const gpt = lines('Codex');
  const agents = agentCounts(world.agents);
  const running = jobs.filter(isRunning).length;
  const work: ReadingLine[] = [
    ...(agents.open > 0
      ? [
          {
            label: 'Agents',
            value: `${agents.working} of ${agents.open} working`,
            title: `${agents.working} of ${agents.open} agents working, ${agents.open - agents.working} idle`,
          },
        ]
      : []),
    ...(jobs.length > 0
      ? [
          {
            label: 'Gates',
            value: `${running} of ${jobs.length} running`,
            title: `${running} gate jobs running, ${jobs.length - running} queued`,
          },
        ]
      : []),
  ];
  const groups: ReadingGroup[] = [
    { heading: 'Claude', lines: claude },
    { heading: 'GPT', lines: gpt },
    { heading: 'Work', lines: work },
  ].filter((g) => g.lines.length > 0);
  const actions: ReadingAction[] = [
    { label: 'Budget', onSelect: () => openUsage('') },
    ...(gpt.length > 0 ? [{ label: 'GPT budget', onSelect: () => openUsage('Codex') }] : []),
    { label: 'Gate jobs', onSelect: () => openGates() },
  ];

  const week = usageChip(usageFor(host, ''), 'sevenDay', now);
  return (
    <Reading
      label={week ? week.title : 'Usage: no reading yet'}
      icon="gauge"
      value={week ? week.percent : '–'}
      tone={week?.tone}
      stale={week?.stale}
      groups={groups}
      actions={actions}
    />
  );
}
