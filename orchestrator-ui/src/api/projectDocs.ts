import { useQuery } from '@tanstack/react-query';
import type { ProjectDocFile, ProjectDocs } from '../protocol/entities';
import type { ProjectId } from '../protocol/ids';
import { useApi } from './ApiProvider';
import { keys } from './keys';

const base = (project: ProjectId) => `/api/projects/${encodeURIComponent(project)}/docs`;

/** A project's **Project docs**: the Doc sections of its `_main` at HEAD. */
export function useProjectDocs(project: ProjectId) {
  const api = useApi();
  return useQuery({
    queryKey: keys.projectDocs.list(project),
    queryFn: ({ signal }) => api.get<ProjectDocs>(base(project), { signal }),
  });
}

/** One file of the project's `_main` at HEAD, whole. Waits while `path` is `''`. */
export function useProjectDocFile(project: ProjectId, path: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.projectDocs.file(project, path),
    queryFn: ({ signal }) =>
      api.get<ProjectDocFile>(`${base(project)}/file?${new URLSearchParams({ path })}`, {
        signal,
      }),
    enabled: path !== '',
  });
}

/** The URL of one file of the project's `_main` at HEAD, as its bytes. */
export const projectDocRawUrl = (project: ProjectId, path: string): string =>
  `${base(project)}/raw?${new URLSearchParams({ path })}`;
