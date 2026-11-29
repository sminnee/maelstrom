import { TriangleAlert } from 'lucide-react';
import styles from './ProjectWarningMark.module.css';

/** The mark beside a project's name when the project has **Project warnings**. */
export function ProjectWarningMark({ warnings }: { warnings: readonly string[] }) {
  if (warnings.length === 0) return null;
  const text = warnings.join('\n');
  return (
    <span
      className={styles.mark}
      role="img"
      aria-label={text}
      title={text}
      data-testid="project-warning"
    >
      <TriangleAlert size={12} aria-hidden="true" />
    </span>
  );
}
