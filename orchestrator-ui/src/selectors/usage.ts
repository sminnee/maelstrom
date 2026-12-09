/**
 * What the top bar's chips read: the account's budget, and how many agents run.
 *
 * Pure, and takes `now` rather than reading the clock, so a reading's age and
 * pace are a table of cases rather than a timing test. `useNow` makes it tick.
 *
 * A chip's colour reads pace, not a percentage: the budget quotient in
 * `CONTEXT.md`. Elapsed time is half of every reading here — the clock for the
 * five-hour window, the working week for the seven-day one — which is why `now`
 * reaches further in than the age check.
 *
 * The latest reading is the current reading, whatever its age: see the budget
 * quotient in `CONTEXT.md`.
 */
import type { Agent, HostUsage } from '../protocol/entities';
import { isWorking } from '../protocol/progress';
import type { ChipTone } from '../protocol/chipTone';
import type { WorkCalendar } from '../protocol/workCalendar';
import { WORKING_WEEK, weightedFractionLeft } from '../protocol/workCalendar';
import { ago, silentFor } from '../protocol/time';
import { isLive } from './graph';

/** Which window a chip reads. The two the account is billed against. */
export type UsageKey = 'fiveHour' | 'sevenDay';

/**
 * How old a reading may be before the title says when it was taken.
 *
 * Fifteen minutes rides out the gaps between turns, so an active desk does not
 * carry `as of` on every title. The age changes no figure and no tone: see the
 * module docblock.
 */
const AGED_AFTER_MS = 15 * 60_000;

/**
 * The most of a window a reading will admit is left, 0 to 1.
 *
 * Without it a fresh window is ahead of pace on its first turn, because the
 * whole window remains and any spend at all clears the quotient. It binds only
 * while more than 95% of the window is left — a no-op after that — so what it
 * buys is a quiet start until more than 5% of the budget is gone.
 *
 * It bounds the quotient alone. It is a tone-suppression device, not a measure
 * of elapsed time, so a figure a reader sees must not be capped by it.
 */
const MAX_TIME_LEFT = 0.95;

/**
 * Where the quotient changes the tone.
 *
 * One is the pace the window sets, and the comparison is strict: on pace is
 * the window working as intended, so the boundary belongs to the quiet side.
 * 1.5 is an escalation point with no such meaning, so it is inclusive — and
 * loose either way, because a quotient is a ratio of two floats and lands on
 * a round number only by luck. 60% spent with exactly three hours of five
 * left is 1.5 in arithmetic and 1.4999999999999998 here.
 */
const AMBER_AT = 1;
const RED_AT = 1.5;

/**
 * How long each window runs. Nominal — the wire names the reset but never the
 * start, so the length is what makes elapsed time readable. See
 * `docs/dev/agent-daemon.md`.
 */
const LENGTH: Record<UsageKey, number> = {
  fiveHour: 5 * 3_600_000,
  sevenDay: 7 * 86_400_000,
};

const NAMES: Record<UsageKey, string> = {
  fiveHour: '5-hour limit',
  sevenDay: '7-day limit',
};

/**
 * What each window measures its elapsed time against. `null` is wall clock.
 *
 * A table rather than a test on the key, so a window added later has to state
 * its answer. The five-hour window stays on the clock deliberately: it is
 * shorter than the working day it sits inside, so a calendar would soften the
 * reading it exists to give. See the budget quotient in `CONTEXT.md`.
 */
const CALENDAR: Record<UsageKey, WorkCalendar | null> = {
  fiveHour: null,
  sevenDay: WORKING_WEEK,
};

/** What one usage reading shows. */
export interface UsageChip {
  percent: string;
  tone: ChipTone;
  /** The window has reset since the reading, so the chip goes faint. Age alone never sets it. */
  stale: boolean;
  title: string;
  /**
   * The share of the window's budget the schedule allows by now, such as `30%`. `null` for a
   * window with no reset, or one that has reset: neither has a schedule to compare against.
   */
  budget: string | null;
}

/** Where a window starts and resets, in ms, and what it measures elapsed time against. */
export interface WindowSpan {
  start: number;
  end: number;
  calendar: WorkCalendar | null;
}

/**
 * The span of the window that resets at `resetsAt`, in unix seconds. The wire
 * names the reset but never the start, so the nominal length is what makes the
 * window's beginning readable.
 */
export function windowSpan(key: UsageKey, resetsAt: number): WindowSpan {
  const end = resetsAt * 1000;
  return { start: end - LENGTH[key], end, calendar: CALENDAR[key] };
}

/** One account's reading off the host. `Codex` is the Codex account; any other name is Claude. */
export function usageFor(
  host: { usage: HostUsage | null; codexUsage: HostUsage | null } | null | undefined,
  account: string,
): HostUsage | null | undefined {
  return account === 'Codex' ? host?.codexUsage : host?.usage;
}

/** What one window reads, both halves of it. */
export interface BudgetReading {
  /** The budget quotient: time left over budget left. `null` when nothing dates the window. */
  quotient: number | null;
  /**
   * The fraction of the window still to run, weighted where the window uses a
   * calendar. Floored at 0 but never capped: `MAX_TIME_LEFT` bounds the
   * quotient, and this is the figure the title reports.
   */
  timeLeft: number;
}

/**
 * How a window is doing, as both figures rather than only their ratio. The
 * budget quotient in `CONTEXT.md`.
 *
 * `quotient` is `null` when nothing dates the window: with no reset there is
 * no pace to be ahead of, the same way a window with no figure draws no chip.
 */
export function budgetReading(
  key: UsageKey,
  utilization: number,
  resetsAt: number,
  now: number,
): BudgetReading {
  // Negated so an unreadable stamp returns no quotient too: `NaN <= 0` is false,
  // and a NaN quotient would read as on pace. A non-finite utilization goes the
  // same way — it reaches the wire intact from Python's `float("nan")`, and
  // would otherwise render a literal `NaN%`.
  if (!(resetsAt > 0) || !Number.isFinite(utilization)) return { quotient: null, timeLeft: 0 };
  const { start, end, calendar } = windowSpan(key, resetsAt);
  const fraction = calendar
    ? weightedFractionLeft(start, end, now, calendar)
    : (end - now) / LENGTH[key];
  // Floored outside the branch, so both paths keep the guard. A reset already
  // past leaves no time, never a negative amount: a negative quotient would
  // sort below every threshold and read as the healthiest window on the bar.
  const timeLeft = Math.max(0, fraction);
  const budgetLeft = 1 - utilization;
  // Nothing left to divide by. A spent budget is past any pace, not undefined.
  if (budgetLeft <= 0) return { quotient: Infinity, timeLeft };
  // The cap belongs to the quotient alone. It suppresses the tone at the start
  // of a window, and is not a claim about elapsed time — reporting it as one
  // would tell a reader a fresh window already allows for 5% of the spend.
  return { quotient: Math.min(MAX_TIME_LEFT, timeLeft) / budgetLeft, timeLeft };
}

/**
 * The tone a quotient deserves.
 *
 * On pace is quiet: the budget and the clock running out together is the
 * window working as intended, not news.
 */
export function usageTone(quotient: number | null): ChipTone {
  if (quotient === null) return 'neutral';
  if (quotient >= RED_AT) return 'bad';
  if (quotient > AMBER_AT) return 'busy';
  return 'neutral';
}

/**
 * Whether a chip is worth a band that only a notable reading earns.
 *
 * Notable means ahead of pace, which is what `usageTone` already reads. A
 * window keeping up says nothing that changes whether to start more work.
 * A reading whose window has reset is out whatever its tone: `Reading`
 * greys it, and it is about a window that ended. An aged reading is not out:
 * its tone is read against the time now.
 */
export function isNotable(chip: UsageChip): boolean {
  return !chip.stale && (chip.tone === 'busy' || chip.tone === 'bad');
}

/**
 * One window's chip, or `null` when there is no reading to show.
 *
 * `null` rather than a zero: a bar with no chip is honest about knowing
 * nothing, where `0%` would claim a budget nobody has reported.
 *
 * `account` names whose budget it is in the title, such as `Codex`. Empty is
 * the Claude account.
 */
export function usageChip(
  usage: HostUsage | null | undefined,
  key: UsageKey,
  now: number,
  account = '',
): UsageChip | null {
  const window = usage?.[key];
  if (!usage || !window) return null;
  const stale = hasReset(window.resetsAt, now);
  const percent = `${Math.round(window.utilization * 100)}%`;
  const { quotient, timeLeft } = budgetReading(key, window.utilization, window.resetsAt, now);
  const tone = usageTone(quotient);
  const budget = stale || !(window.resetsAt > 0) ? null : budgetPercent(timeLeft);
  return {
    percent,
    // What the reading deserves, said plainly. `Reading` is what refuses to
    // draw it loud once its window has reset.
    tone,
    stale,
    title: titleFor(
      windowName(key, account),
      percent,
      window.resetsAt,
      usage.at,
      now,
      stale,
      budget,
    ),
    budget,
  };
}

/** The share of the budget the schedule allows by now, rounded as the spend is. */
function budgetPercent(timeLeft: number): string {
  return `${Math.round((1 - timeLeft) * 100)}%`;
}

/** The window's name, such as `7-day limit` or `Codex 7-day limit`. Empty `account` is Claude. */
export function windowName(key: UsageKey, account = ''): string {
  return account ? `${account} ${NAMES[key]}` : NAMES[key];
}

/** `as of 3h ago` for a reading older than `AGED_AFTER_MS`, else empty. */
export function asOf(at: string, now: number): string {
  const age = silentFor(at, now);
  return age !== null && age > AGED_AFTER_MS ? `as of ${ago(at, now)} ago` : '';
}

/**
 * Whether the window a reading belongs to has reset since. Its spend is then a
 * figure for a window that ended, and says nothing about the current one.
 *
 * A window with no reset never reads as reset: nothing says it ended.
 */
function hasReset(resetsAt: number, now: number): boolean {
  return resetsAt > 0 && resetsAt * 1000 <= now;
}

/**
 * The chip's sentence: what is spent, what the window allows for by now, and
 * how long is left.
 *
 * Both figures are rounded by the same rule, so they are comparable. They are
 * what separates an amber chip from a red one in words, not only in hue.
 *
 * An aged reading adds when it was taken. Its figures stay: nothing was spent
 * since. A reading whose window has reset gives no budget figure and no reset
 * time. Both would be about a window that ended.
 */
function titleFor(
  name: string,
  percent: string,
  resetsAt: number,
  at: string,
  now: number,
  stale: boolean,
  budget: string | null,
): string {
  const head = `${name}: ${percent} consumed`;
  const aged = asOf(at, now);
  if (stale) return `${head} in a window that has reset${aged && `, ${aged}`}`;
  const resets = resetsIn(resetsAt, now);
  // A window the source gave no reset for says nothing about one, the same way
  // a window with no figure draws no chip. Without a window there is also no
  // budget figure to compare the spend against.
  if (!resets || !budget) return aged ? `${head}, ${aged}` : head;
  const sentence = `${head} compared to ${budget} budget. ${resets} remaining`;
  return aged ? `${sentence}. Reading ${aged}` : sentence;
}

/**
 * How long until the window rolls over: `6d 1h`, `2h 40m`, `40m`, or `<1m`.
 * Empty when the source named no reset, which reaches here as a zero.
 *
 * Its own formatter rather than `ago`, which rounds to one unit — the hour
 * alone would say "2h" for anything from two hours to three, and the reset is
 * read precisely because the reader is deciding whether to wait for it.
 *
 * It carries a day step because the seven-day window spends most of its life
 * there: in hours alone a fresh week reads "167h 12m", which is the
 * unreadable form this formatter exists to avoid.
 */
function resetsIn(resetsAt: number, now: number): string {
  if (resetsAt <= 0) return '';
  const left = resetsAt * 1000 - now;
  if (left <= 0) return 'now';
  return duration(left);
}

/** A span of `ms` in `resetsIn`'s steps: `6d 1h`, `2h 40m`, `40m`, or `<1m`. */
export function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1m';
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  // Past a day the minutes are noise: nobody waiting six days needs them.
  if (days) return `${days}d ${hours % 24}h`;
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

/** How many agents are alive, and how many of those are mid-turn. */
export interface AgentCounts {
  open: number;
  working: number;
}

/**
 * The counts the `agents` chip shows.
 *
 * Subagents are left to their parent: one `Agent` call would otherwise raise
 * the count twice for work the operator thinks of as one agent.
 */
export function agentCounts(agents: Record<string, Agent>): AgentCounts {
  let open = 0;
  let working = 0;
  for (const agent of Object.values(agents)) {
    if (agent.parent || !isLive(agent)) continue;
    open += 1;
    if (isWorking(agent)) working += 1;
  }
  return { open, working };
}
