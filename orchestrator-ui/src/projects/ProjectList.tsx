import { useMemo } from 'react';
import { useWorld } from '../api/useWorld';
import { useAddProjectDialog, useProjectDetail } from '../nav/useOverlays';
import { listProjects } from '../selectors/projects';
import { ProjectLinks } from './ProjectMenu';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import list from '../comms/CommList.module.css';
import styles from './ProjectList.module.css';

/** Every project, with its open worktrees, and the way to add one. A row opens its detail. */
export function ProjectList() {
  const { world, status } = useWorld();
  const addProject = useAddProjectDialog();
  const detail = useProjectDetail();
  const rows = useMemo(() => listProjects(world), [world]);

  return (
    <div className={list.view} data-testid="project-list">
      <div className={`${list.head} ${styles.head}`}>
        <span className={list.count}>
          {rows.length} {rows.length === 1 ? 'project' : 'projects'}
        </span>
        <AppButton variant="ink" icon={actionIcon('new')} onClick={addProject.open}>
          Add project
        </AppButton>
      </div>
      <table className={`${list.table} ${styles.table}`}>
        <thead className={styles.columns}>
          <tr>
            <th>Project</th>
            <th>Worktrees</th>
            <th>Linear</th>
            <th>Links</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            // The name's button is the keyboard way in. Its click bubbles to the row's.
            <tr
              key={row.id}
              data-project-id={row.id}
              className={styles.row}
              onClick={() => detail.open(row.id)}
            >
              <td className={`${styles.name} truncate`}>
                <button type="button" className={styles.open}>
                  {row.name}
                </button>
              </td>
              <td className="nowrap">{`${row.openWorktrees} open`}</td>
              <td className={row.hasLinear ? undefined : styles.faint} data-linear={row.hasLinear}>
                {row.hasLinear ? 'Linear' : 'none'}
              </td>
              <td className="nowrap">
                <ProjectLinks project={row} className={styles.links} />
              </td>
            </tr>
          ))}
          {status === 'ready' && rows.length === 0 && (
            <tr>
              <td colSpan={4} className={styles.faint}>
                No projects yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
