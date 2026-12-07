import { createElement, type ReactElement } from 'react';
import { Icon, type IconName } from './Icon';
import {
  Archive,
  AudioLines,
  Ban,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleArrowDown,
  CircleDot,
  CirclePlay,
  ExternalLink,
  Eye,
  FoldVertical,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderX,
  GitMerge,
  ListFilter,
  Link2,
  Link2Off,
  MessageCircleQuestionMark,
  MessageSquarePlus,
  Mic,
  OctagonX,
  PanelRight,
  Pencil,
  Pin,
  Play,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Rocket,
  RotateCcw,
  RotateCw,
  Save,
  SendHorizontal,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from 'lucide-react';

/**
 * The verbs the brand icon set draws (`icons.ts`). The rest fall back to lucide
 * below, until the brand set has an icon for them.
 */
const BRAND: Partial<Record<ActionVerb, IconName>> = {
  approve: 'check',
  back: 'back',
  close: 'close',
  comment: 'comment',
  decline: 'close',
  deny: 'close',
  dismiss: 'close',
  disclose: 'down',
  edit: 'edit',
  external: 'external',
  filter: 'filter',
  merge: 'merge',
  new: 'plus',
  next: 'chevron',
  pageNext: 'chevron',
  pagePrevious: 'back',
  pin: 'pin',
  refresh: 'sync',
  resolve: 'check',
  resume: 'play',
  send: 'send',
  start: 'play',
  stop: 'stop',
  sync: 'sync',
  talk: 'mic',
  terminal: 'terminal',
};

/**
 * The app's icon vocabulary: one verb, one icon. A call site names the verb
 * and never imports lucide. The desk icons and the GitHub mark stay hand-drawn.
 */
const ICONS = {
  approve: Check,
  archive: Archive,
  ask: MessageCircleQuestionMark,
  back: ArrowLeft,
  close: X,
  closeWorktree: FolderX,
  comment: MessageSquarePlus,
  compact: FoldVertical,
  delete: Trash2,
  decline: X,
  deny: X,
  dismiss: X,
  disclose: ChevronDown,
  edit: Pencil,
  envRestart: RotateCw,
  envStart: Power,
  envStop: PowerOff,
  external: ExternalLink,
  filter: ListFilter,
  folder: Folder,
  folderOpen: FolderOpen,
  freeAgent: Bot,
  launch: Rocket,
  link: Link2,
  merge: GitMerge,
  new: Plus,
  next: ArrowRight,
  openInPanel: PanelRight,
  pageNext: ChevronRight,
  pagePrevious: ChevronLeft,
  pin: Pin,
  refresh: RotateCw,
  removeWorktree: FolderMinus,
  reopen: Undo2,
  resolve: CheckCheck,
  resume: CirclePlay,
  retry: RotateCcw,
  save: Save,
  send: SendHorizontal,
  start: Play,
  stop: Square,
  suggest: Sparkles,
  talk: Mic,
  sync: RefreshCw,
  terminal: SquareTerminal,
  terminate: OctagonX,
  update: CircleArrowDown,
  unlink: Link2Off,
  view: Eye,
  voice: AudioLines,
} satisfies Record<string, LucideIcon>;

export type ActionVerb = keyof typeof ICONS;

/** The icon for `verb`. `className` sizes an icon outside a button, e.g. in a link. */
export function actionIcon(verb: ActionVerb, className?: string): ReactElement {
  const brand = BRAND[verb];
  if (brand) return createElement(Icon, { name: brand, size: '1em', className });
  return createElement(ICONS[verb], { className });
}

/**
 * The glyph of a **Step**'s state in the console. A state, not a verb, so it
 * has its own map; lucide stays imported here alone.
 */
const STEP_ICONS = {
  pending: Circle,
  running: CircleDot,
  done: 'check',
  refused: Ban,
  failed: 'close',
} satisfies Record<string, LucideIcon | IconName>;

export function stepIcon(state: keyof typeof STEP_ICONS, className?: string): ReactElement {
  const icon = STEP_ICONS[state];
  if (typeof icon === 'string') return createElement(Icon, { name: icon, size: '1em', className });
  return createElement(icon, { className });
}
