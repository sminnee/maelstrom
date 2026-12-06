import { useRef, type KeyboardEvent } from 'react';
import styles from './KnobSwitch.module.css';

export interface KnobOption<T extends string> {
  id: T;
  label: string;
}

/**
 * The Open or All switch: two or three labelled options in one pill, with a
 * knob below the chosen one. A radio group: the chosen option is checked and
 * takes the tab stop, and the arrow keys move the choice.
 *
 * A `null` value draws no knob: the choice is one the switch cannot name, such
 * as a status set picked in Filter. The first option then takes the tab stop.
 */
export function KnobSwitch<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly KnobOption<T>[];
  value: T | null;
  onChange: (id: T) => void;
}) {
  const group = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const at = options.findIndex((o) => o.id === value);
    // With no knob, the first arrow press picks the option the key points at from the start.
    const next =
      at < 0 ? (step > 0 ? 0 : options.length - 1) : (at + step + options.length) % options.length;
    onChange(options[next]!.id);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div
      ref={group}
      className={styles.switch}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {options.map((option, index) => {
        const checked = option.id === value;
        const tabStop = checked || (value === null && index === 0);
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={tabStop ? 0 : -1}
            className={styles.option}
            onClick={() => onChange(option.id)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
