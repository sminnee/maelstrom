import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { projectDocRawUrl, useProjectDocFile, useProjectDocs } from '../api/projectDocs';
import { useLayoutMode } from '../layout/useLayoutMode';
import { HEADING_ID_PREFIX, Markdown, type ResolveLink } from '../markdown/Markdown';
import { resolveRepoPath } from '../markdown/repoPath';
import { toHref, withLoc } from '../nav/location';
import { useLoc } from '../nav/useNav';
import type { ProjectId } from '../protocol/ids';
import { docsTab } from '../selectors/tabs';
import { useOpenPanelTab } from '../shell/useOpenPanelTab';
import { AppButton } from '../ui/AppButton';
import { docLink } from './docLinks';
import { DocsTree } from './DocsTree';
import styles from './DocsTab.module.css';

/**
 * The **Docs tab**: a project's docs from `_main` at HEAD. The tree of Doc sections is on the
 * left, the rendered doc on the right. `path` `''` shows the first doc of the first section.
 */
export function DocsTab({
  project,
  path,
  fragment,
}: {
  project: ProjectId;
  path: string;
  fragment?: string;
}) {
  const docs = useProjectDocs(project);
  const sections = docs.data?.sections ?? [];
  const shown = path || sections[0]?.docs[0]?.path || '';
  const file = useProjectDocFile(project, shown);
  const narrow = useLayoutMode() === 'narrow';
  // On a phone the doc needs the width: the list starts hidden, and a pick hides it.
  const [treeOpen, setTreeOpen] = useState(!narrow);
  const openPanelTab = useOpenPanelTab();
  const loc = useLoc();
  const body = useRef<HTMLDivElement>(null);

  // Markdown re-parses the doc when the resolver changes, so the resolver closes over the
  // doc and the project alone. The location and the opener change on each render: a ref
  // holds the latest of each.
  const nav = useRef({ loc, openPanelTab });
  useLayoutEffect(() => {
    nav.current = { loc, openPanelTab };
  });
  const resolveLink = useCallback<ResolveLink>(
    (href) => {
      const target = docLink(shown, href);
      switch (target.kind) {
        case 'doc': {
          const tab = docsTab(project, target.path, target.fragment || undefined);
          return {
            href: toHref(withLoc(nav.current.loc, { panel: tab, projectDetail: null })),
            onOpen: () => nav.current.openPanelTab(tab),
          };
        }
        case 'file':
          return { href: projectDocRawUrl(project, target.path), external: true };
        case 'external':
          return { href: target.href, external: true };
      }
    },
    [shown, project],
  );
  const resolveSrc = useCallback(
    (ref: string) => {
      const target = resolveRepoPath(shown, ref);
      return target ? projectDocRawUrl(project, target.path) : ref;
    },
    [shown, project],
  );

  const text = file.data?.text;
  useEffect(() => {
    if (!fragment) {
      body.current?.scrollTo?.({ top: 0 });
      return;
    }
    const heading = body.current?.querySelector(`#${CSS.escape(HEADING_ID_PREFIX + fragment)}`);
    heading?.scrollIntoView({ block: 'start' });
  }, [fragment, shown, text]);

  if (docs.isError)
    return (
      <div className={styles.empty} role="alert">
        Could not load the docs: {docs.error.message}
      </div>
    );
  if (!docs.data) return <div className={styles.empty}>Loading…</div>;
  if (sections.length === 0)
    return (
      <div className={styles.empty}>
        No docs. Name them with <code>docs:</code> in the project&apos;s{' '}
        <code>.maelstrom.yaml</code>: see <code>docs/reference/configuration.md</code>.
      </div>
    );

  return (
    <div className={styles.docs} data-tree={treeOpen || undefined}>
      <div className={styles.bar}>
        <AppButton
          variant="quiet"
          aria-expanded={treeOpen}
          aria-controls="docs-tree"
          onClick={() => setTreeOpen((was) => !was)}
        >
          {treeOpen ? 'Hide list' : 'Show list'}
        </AppButton>
        <span className={styles.path}>{shown}</span>
      </div>
      <div className={styles.cols}>
        {treeOpen && (
          <div id="docs-tree" className={styles.treePane}>
            <DocsTree
              sections={sections}
              active={shown}
              hrefOf={(to) =>
                toHref(withLoc(loc, { panel: docsTab(project, to), projectDetail: null }))
              }
              onPick={(to) => {
                openPanelTab(docsTab(project, to));
                if (narrow) setTreeOpen(false);
              }}
            />
          </div>
        )}
        <div className={styles.body} ref={body}>
          <div className={styles.column}>
            {file.isError ? (
              <p className={styles.note} role="alert">
                Could not load {shown}: {file.error.message}
              </p>
            ) : !file.data ? (
              <p className={styles.note}>Loading…</p>
            ) : file.data.truncated ? (
              <p className={styles.note}>{shown} is too large to show.</p>
            ) : text === null || text === undefined ? (
              <p className={styles.note}>{shown} is not text.</p>
            ) : (
              <Markdown
                source={text}
                resolveSrc={resolveSrc}
                resolveLink={resolveLink}
                headingIds
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
