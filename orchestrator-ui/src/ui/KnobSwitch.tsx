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
 */
export function KnobSwitch<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly KnobOption<T>[];
  value: T;
  onChange: (id: T) => void;
}) {
  const group = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const at = options.findIndex((o) => o.id === value);
    const next = (at + step + options.length) % options.length;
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
      {options.map((option) => {
        const checked = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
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
