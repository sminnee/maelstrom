import { useId } from 'react';
import type { TaskSkill } from '../protocol/entities';
import type { PermissionMode } from '../protocol/modes';
import { choiceForFields, choicesFor } from '../protocol/planningLevel';
import styles from '../ui/Dialog.module.css';

/**
 * How much planning the work gets, as a radio group over `command` and `mode`.
 *
 * The radio and the two Advanced fields are one value read two ways, never two
 * values kept in step: choosing a level writes both fields, and editing either
 * field re-derives the level. A pair no level or skill stands for shows an N/A radio,
 * which appears only while it is selected — there is nothing to choose there,
 * it only says where the fields have got to.
 *
 * The project's task skills follow the three levels, as more radios of the
 * same kind: each one writes its own command and mode pair.
 */
export function PlanningLevelField({
  command,
  mode,
  skills,
  onChange,
  readOnly,
}: {
  command: string;
  mode: PermissionMode;
  /** The task skills of the task's project. */
  skills: readonly TaskSkill[];
  onChange: (fields: { command: string; mode: PermissionMode }) => void;
  readOnly?: boolean;
}) {
  // Document-global, so nothing else on the page may share it.
  const name = useId();
  const choices = choicesFor(skills);
  const chosen = choiceForFields({ command, mode }, choices);

  return (
    <fieldset className={styles.kinds} disabled={readOnly}>
      <legend>Planning</legend>
      {choices.map((choice) => (
        <label key={choice.key} className={styles.kind}>
          <input
            type="radio"
            name={name}
            value={choice.key}
            checked={chosen?.key === choice.key}
            onChange={() => onChange(choice.fields)}
          />
          <span>{choice.label}</span>
        </label>
      ))}
      {/* A reading of Advanced, not a level to choose. */}
      {chosen === null && (
        <label className={styles.kind}>
          <input type="radio" name={name} value="n/a" checked readOnly />
          <span>N/A</span>
        </label>
      )}
    </fieldset>
  );
}
