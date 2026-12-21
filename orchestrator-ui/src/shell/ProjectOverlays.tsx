import { useWorld } from '../api/useWorld';
import {
  useAddProjectDialog,
  useProjectDetail,
  useAbout,
  usePromptDialog,
} from '../nav/useOverlays';
import { PromptDialog } from '../prompts/PromptDialog';
import { AddProject } from '../projects/AddProject';
import { ProjectDetail } from '../projects/ProjectDetail';
import { AboutBox } from '../about/AboutBox';

/**
 * The dialogs about projects, which the location opens over any view: the About box, Add
 * project, and the Project dialog. They chain into each other, so one place draws all three.
 * The prompt dialog draws here too, as one more dialog that the location opens.
 */
export function ProjectOverlays() {
  const { world, status } = useWorld();
  const about = useAbout();
  const add = useAddProjectDialog();
  const detail = useProjectDetail();
  const prompt = usePromptDialog();
  // A fresh install greets the user once per page load, unless another dialog has the screen.
  const firstRun =
    status === 'ready' &&
    Object.keys(world.projects).length === 0 &&
    !about.dismissed &&
    !add.adding &&
    !detail.projectId;
  return (
    <>
      {(about.asked || firstRun) && <AboutBox />}
      {add.adding && <AddProject />}
      {detail.projectId && <ProjectDetail projectId={detail.projectId} />}
      {prompt.promptId && <PromptDialog promptId={prompt.promptId} />}
    </>
  );
}
