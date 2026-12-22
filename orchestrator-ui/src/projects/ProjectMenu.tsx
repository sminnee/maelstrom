import { useWorld } from '../api/useWorld';
import { useGo } from '../nav/useNav';
import type { Project } from '../protocol/entities';
import type { ProjectId } from '../protocol/ids';
import { projectLinks } from '../selectors/projects';
import { docsTab } from '../selectors/tabs';
import { ExternalLink } from '../shell/ExternalLink';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { Menu } from '../ui/Menu';

/** A project's links, each opening in a new browser tab. */
export function ProjectLinks({
  project,
  className,
}: {
  project: Pick<Project, 'repoUrl' | 'links'>;
  className?: string;
}) {
  const links = projectLinks(project);
  if (links.length === 0) return null;
  return (
    <span className={className}>
      {links.map((link) => (
        <ExternalLink key={`${link.label} ${link.url}`} href={link.url}>
          {link.label}
        </ExternalLink>
      ))}
    </span>
  );
}

/**
 * The **Project menu**: a ▾ button beside a project's name on the desk. It opens the project's Docs
 * tab, its links, and its Project dialog.
 */
export function ProjectMenu({ project, className }: { project: ProjectId; className?: string }) {
  const { world } = useWorld();
  const openPanelTab = useOpenPanelTab();
  const go = useGo();
  const row = world.projects[project];
  const name = row?.name ?? project;
  return (
    <Menu
      label={`${name} menu`}
      icon="down"
      triggerClassName={className}
      groups={[
        {
          items: [
            { label: 'Docs', icon: 'file', onSelect: () => openPanelTab(docsTab(project)) },
            ...(row ? projectLinks(row) : []).map((link) => ({
              label: link.label,
              icon: 'external' as const,
              href: link.url,
            })),
            {
              label: 'Project details',
              icon: 'list',
              onSelect: () => go({ projectDetail: project }),
            },
          ],
        },
      ]}
    />
  );
}
