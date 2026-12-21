import { useAppStore } from '../store/store';
import type { NewWorkSeed } from '../store/uiSlice';
import type { ProjectId, TaskId } from '../protocol/ids';
import { currentLoc, useRouter } from './router';
import type { ProjectTab } from './location';
import { filterSeed } from '../selectors/filters';
import { guarded } from './openGuard';
import { useGo, useLoc } from './useNav';

/**
 * The task editor, which the location's `edit` opens. A step to the next task replaces the
 * location, and a close goes back: Back never walks through the tasks it showed, or reopens it.
 */
export function useEditor() {
  const { edit } = useLoc();
  const go = useGo();
  const router = useRouter();
  const setEditing = useAppStore((s) => s.setEditorEditing);
  const close = () => {
    setEditing(false);
    go({ edit: null }, { close: true });
  };
  return {
    editingTaskId: edit,
    /** Open a task, in view mode unless `editing` is given. */
    open: (taskId: TaskId, { editing = false }: { editing?: boolean } = {}) =>
      guarded(() => {
        setEditing(editing);
        go({ edit: taskId });
      }),
    /** Step to another task. The mode does not change. */
    step: (taskId: TaskId) => go({ edit: taskId }, { replace: true }),
    close,
    /** Close the editor if it is still open on `taskId`, as the location is now. */
    closeIf: (taskId: TaskId) => {
      if (currentLoc(router).edit === taskId) close();
    },
  };
}

/**
 * The new-work form, which the location's `new` opens. The seed a surface opens it on stays in
 * the store: a URL carries where the user is, not a draft.
 */
export function useNewWork() {
  const { newWork, filters } = useLoc();
  const go = useGo();
  const setSeed = useAppStore((s) => s.setNewWorkSeed);
  return {
    newWorkOpen: newWork,
    /**
     * Open the form, on `seed` if given, else on the filters in force. A surface that opens it
     * with a seed also closes its card.
     */
    open: (seed?: NewWorkSeed) => {
      setSeed(seed ?? filterSeed(filters));
      go({ newWork: true, ...(seed ? { card: null } : {}) });
    },
    close: () => {
      setSeed(null);
      go({ newWork: false }, { close: true });
    },
  };
}

/**
 * The **Project dialog**, which the location's `detail` opens on its `dtab` tab. A close goes
 * back. A tab change replaces the entry: Back closes the dialog, not one tab at a time.
 */
export function useProjectDetail() {
  const { projectDetail, projectTab } = useLoc();
  const go = useGo();
  return {
    projectId: projectDetail,
    tab: projectTab,
    open: (projectId: ProjectId, tab: ProjectTab = 'overview') =>
      go({ projectDetail: projectId, projectTab: tab }),
    showTab: (tab: ProjectTab) => go({ projectTab: tab }, { replace: true }),
    close: () => go({ projectDetail: null }, { close: true }),
  };
}

/** The comm editor, which the location's `cdetail` opens over any view. A close goes back. */
export function useCommDetail() {
  const { commDetail } = useLoc();
  const go = useGo();
  return {
    commId: commDetail,
    open: (commId: string) => guarded(() => go({ commDetail: commId })),
    close: () => go({ commDetail: null }, { close: true }),
  };
}

/** The **About box**, which the location's `about` opens. A close dismisses it. */
export function useAbout() {
  const { about } = useLoc();
  const go = useGo();
  const dismissed = useAppStore((s) => s.ui.aboutDismissed);
  const dismiss = useAppStore((s) => s.dismissAbout);
  return {
    asked: about,
    dismissed,
    /** Keep it shut for the rest of the page load, with no move. */
    dismiss,
    open: () => go({ about: true }),
    close: () => {
      dismiss();
      if (about) go({ about: false }, { close: true });
    },
  };
}

/** The prompt dialog, which the location's `prompt` opens over any view. A close goes back. */
export function usePromptDialog() {
  const { prompt } = useLoc();
  const go = useGo();
  return {
    promptId: prompt,
    open: (promptId: string) => go({ prompt: promptId }),
    close: () => go({ prompt: null }, { close: true }),
  };
}

/** The Add project dialog, which the location's `add` opens. A close goes back. */
export function useAddProjectDialog() {
  const { addProject } = useLoc();
  const go = useGo();
  return {
    adding: addProject,
    /** Open it. From the About box, it takes that dialog's place. */
    open: () => go({ addProject: true, about: false }),
    close: () => go({ addProject: false }, { close: true }),
    /** Swap it for the Project dialog of the project it added. Back does not reopen it. */
    finish: (projectId: ProjectId) =>
      go(
        { addProject: false, projectDetail: projectId, projectTab: 'overview' },
        { replace: true },
      ),
  };
}
