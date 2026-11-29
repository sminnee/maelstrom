import { useQuery } from '@tanstack/react-query';
import type { Project, TaskSkill } from '../protocol/entities';
import { useApi } from './ApiProvider';
import { keys } from './keys';
import { useStartOperation, type OperationStarted } from './operations';

export interface ProjectsBody {
  projects: Project[];
}

export function useProjects() {
  const api = useApi();
  return useQuery({
    queryKey: keys.projects(),
    queryFn: ({ signal }) => api.get<ProjectsBody>('/api/projects', { signal }),
  });
}

/** One project of the world by name, or `undefined` while the projects load or for an unknown name. */
export function useProject(name: string | undefined): Project | undefined {
  return useProjects().data?.projects.find((p) => p.name === name);
}

const NO_SKILLS: readonly TaskSkill[] = [];

/** The **Task skills** of a project, or none while the projects load. */
export function useTaskSkills(name: string | undefined): readonly TaskSkill[] {
  return useProject(name)?.taskSkills ?? NO_SKILLS;
}

/** Clone a git URL as a new project, as `mael project add` does. */
export function useAddProject() {
  return useStartOperation((api, vars: { gitUrl: string }) =>
    api.post<OperationStarted>('/api/projects', vars),
  );
}
