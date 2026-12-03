import { ICONS, type IconName } from './icons';

export type { IconName };

/**
 * One glyph of the brand icon set, in `currentColor`. Decorative: the control
 * that holds it carries the name. 16 px by default; 13 in metadata, 14 in tabs
 * and docks. `'1em'` draws it at its line's size, as `actionIcon` does.
 */
export function Icon({
  name,
  size = 16,
  className,
}: {
  name: IconName;
  size?: number | '1em';
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
      // The drawings are constants of this module, never user text.
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}
