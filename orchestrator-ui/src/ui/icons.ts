/*
 * The brand icon set: the rules are in "The icon set" of `docs/design/brand-guide.md`. A filled
 * part says `fill="currentColor" stroke="none"`. `Icon.tsx` draws one.
 */
export const ICONS = {
  branch:
    '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="7" r="2.2"/><path d="M6 7.2v9.6M18 9.2c0 5-12 3-12 7.6"/>',
  pr: '<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 8.2v7.6M18 15.8V10a3 3 0 0 0-3-3h-3M14 4.5 11.5 7 14 9.5"/>',
  changes: '<path d="M5 4h9l5 5v11H5zM9.5 12.5h5M12 10v5M9.5 17.5h5"/>',
  sync: '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5"/>',
  more: '<circle fill="currentColor" stroke="none" cx="5" cy="12" r="1.6"/><circle fill="currentColor" stroke="none" cx="12" cy="12" r="1.6"/><circle fill="currentColor" stroke="none" cx="19" cy="12" r="1.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  attach:
    '<path d="M20 11.5 12.4 19a5 5 0 0 1-7-7l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7L10 16.7a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  terminal: '<path d="m5 7 5 5-5 5M13 17h6"/>',
  warn: '<path d="M12 4 21 19H3zM12 10v4M12 16.6v.4"/>',
  graph:
    '<path d="M3 8h7l5 8h6"/><circle fill="currentColor" stroke="none" cx="6" cy="8" r="2"/><circle fill="currentColor" stroke="none" cx="18" cy="16" r="2"/>',
  kanban: '<path d="M5 5v14M12 5v8M19 5v11"/>',
  list: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  doc: '<path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>',
  session: '<path d="M4 5h16v11H9l-5 4z"/>',
  gauge: '<path d="M4 16a8 8 0 0 1 16 0M12 16l4-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/>',
  merge:
    '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="13" r="2.2"/><path d="M6 7.2v9.6M6 7.2c0 4 4 5.8 9.8 5.8"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 6H5v13h13v-6"/>',
  comm: '<path d="M4 10v4h3l8 4V6l-8 4zM18 9.5a4 4 0 0 1 0 5M8 14.5V19"/>',
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  comment: '<path d="M5 5h14v10h-8l-4 4v-4H5z"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2"/>',
  /* A desk with an arrow up from it, and one down at it. The arrow is its own part, so a
     caller can colour it (`shell/DeskIcon.module.css`). */
  offDesk:
    '<path d="M7 16h10l3 5H4z"/><path data-part="arrow" stroke="currentColor" d="M12 12V3M8 7l4-4 4 4"/>',
  onDesk:
    '<path d="M7 16h10l3 5H4z"/><path data-part="arrow" stroke="currentColor" d="M12 3v9M8 8l4 4 4-4"/>',
  /* A panel with its right half filled: a tab that shows in the body's right half. */
  split:
    '<rect x="3" y="5" width="18" height="14" rx="2"/><path fill="currentColor" d="M12 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7z"/>',
} as const;

export type IconName = keyof typeof ICONS;
