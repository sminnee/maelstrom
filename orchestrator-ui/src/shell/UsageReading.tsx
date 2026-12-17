import { useGateJobs } from '../api/gateJobs';
import { useHost } from '../api/host';
import { useWorldSelect } from '../api/worldStore';
import {
  agentCounts,
  usageChip,
  usageFor,
  type UsageChip,
  type UsageKey,
} from '../selectors/usage';
import { useAbout } from '../nav/useOverlays';
import { useAppStore } from '../store/store';
import { Reading, type ReadingAction, type ReadingGroup, type ReadingLine } from '../ui/Reading';
import { useNow } from '../ui/useNow';
import { isRunning } from './GatesDialog';

const WINDOWS: { key: UsageKey; label: string }[] = [
  { key: 'sevenDay', label: 'Week' },
  { key: 'fiveHour', label: '5 h window' },
];

/** `45% vs 30%`: the spend, then the share the schedule allows by now. */
const spendVsBudget = (chip: UsageChip) =>
  chip.budget ? `${chip.percent} vs ${chip.budget}` : chip.percent;

/**
 * The top bar's one reading: the usage of the week of the Claude account, the reading the
 * user watches most. Its popout reads the 5 h window, the GPT account, the agents and the
 * gates. Its Machine line opens the About box on what uses the machine. Each account's Week line reads its spend against the schedule, and opens the Budget
 * chart of that account. An action opens the gate jobs.
 *
 * It reads the clock through `useNow` because pace moves on its own: no event comes while
 * the desk is quiet, but the budget by now still grows, and the window still resets.
 */
export function UsageReading() {
  const host = useHost().data?.host ?? undefined;
  const now = useNow();
  const agents = useWorldSelect((w) => agentCounts(w.agents));
  const jobs = useGateJobs().data?.gateJobs ?? [];
  const openUsage = useAppStore((s) => s.openUsage);
  const openGates = useAppStore((s) => s.openGates);
  const about = useAbout();

  /** One account's lines. A window with no reading has no line: `0%` would claim a budget. */
  const lines = (account: string): ReadingLine[] =>
    WINDOWS.flatMap(({ key, label }) => {
      const chip = usageChip(usageFor(host, account), key, now, account);
      if (!chip) return [];
      const week = key === 'sevenDay';
      return [
        {
          label,
          value: week ? spendVsBudget(chip) : chip.percent,
          title: chip.title,
          tone: chip.tone,
          stale: chip.stale,
          onSelect: week ? () => openUsage(account) : undefined,
        },
      ];
    });
  const claude = lines('');
  const gpt = lines('Codex');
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
    {
      label: 'Machine',
      value: 'What uses it',
      title: 'Show what uses the machine',
      onSelect: about.openOnUsage,
    },
  ];
  const groups: ReadingGroup[] = [
    { heading: 'Claude', lines: claude },
    { heading: 'GPT', lines: gpt },
    { heading: 'Work', lines: work },
  ].filter((g) => g.lines.length > 0);
  const actions: ReadingAction[] = [{ label: 'Gate jobs', onSelect: () => openGates() }];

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
