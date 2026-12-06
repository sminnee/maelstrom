import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { Dialog } from '../ui/Dialog';
import styles from './OpenItem.module.css';

/**
 * Where an open item draws. `slot`: beside its list, on the list's own pane. `side`: a side
 * sheet over any other screen. `centre`: the narrow layout's modal, which fills the screen.
 */
export type OpenItemPlace = 'slot' | 'side' | 'centre';

/**
 * One open item, such as the open task: its head, its body and its dock, in one of the places
 * of `OpenItemPlace`. The caller says which: only the shell knows the pane in view.
 *
 * In the slot the list stays usable, so the slot traps no focus. Escape still closes it, as
 * it closes the sheet: see `Slot`.
 */
export function OpenItem({
  place,
  label,
  onClose,
  testId,
  children,
}: {
  place: OpenItemPlace;
  /** The item's accessible name. */
  label: string;
  /** Escape, the close button, and a click on the sheet's backdrop. */
  onClose: () => void;
  testId?: string;
  children: ReactNode;
}) {
  if (place === 'slot')
    return (
      <Slot label={label} onClose={onClose} testId={testId}>
        {children}
      </Slot>
    );
  return (
    <Dialog
      label={label}
      onClose={onClose}
      testId={testId}
      placement={place === 'side' ? 'side' : 'centre'}
      className={styles.sheet}
    >
      <div className={styles.item}>{children}</div>
    </Dialog>
  );
}

/**
 * The open item beside its list. It takes the focus on open, so a screen reader reads it from
 * its start. Escape closes it while the focus is in it, or on no element, as after a button in
 * it goes. A control that keeps its own Escape, such as a menu, stops it first.
 */
function Slot({
  label,
  onClose,
  testId,
  children,
}: {
  label: string;
  onClose: () => void;
  testId?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLElement | null>(null);
  const open = useCallback((el: HTMLElement | null) => {
    box.current = el;
    el?.focus({ preventScroll: true });
  }, []);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const at = document.activeElement;
      if (at !== document.body && !box.current?.contains(at)) return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <section
      ref={open}
      className={`${styles.slot} ${styles.item}`}
      aria-label={label}
      data-testid={testId}
      tabIndex={-1}
    >
      {children}
    </section>
  );
}

/** A pane's list with its open item beside it, in the `slot` place. */
export function OpenItemSplit({ children }: { children: ReactNode }) {
  return <div className={styles.split}>{children}</div>;
}

/** The head of an open item: its title row, then its facts. */
export function OpenItemHead({ children }: { children: ReactNode }) {
  return <div className={styles.head}>{children}</div>;
}

/** The body of an open item, which scrolls between the head and the dock. */
export function OpenItemBody({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>;
}
