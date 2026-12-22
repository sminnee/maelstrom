import type { MouseEvent } from 'react';
import { fileTree, type TreeNode } from '../changes/tree';
import type { DocSection } from '../protocol/entities';
import styles from './DocsTab.module.css';

/** The Docs tab's tree: each Doc section, as folders or as a flat list of titles. */
export function DocsTree({
  sections,
  active,
  hrefOf,
  onPick,
}: {
  sections: DocSection[];
  active: string;
  hrefOf: (path: string) => string;
  onPick: (path: string) => void;
}) {
  const link = (path: string, label: string) => (
    <a
      className={styles.docLink}
      href={hrefOf(path)}
      aria-current={path === active ? 'page' : undefined}
      title={path}
      onClick={(event: MouseEvent) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        onPick(path);
      }}
    >
      {label}
    </a>
  );
  const branch = (nodes: TreeNode[]) => (
    <ul className={styles.treeList}>
      {nodes.map((node) =>
        node.kind === 'file' ? (
          <li key={node.path}>{link(node.path, node.name)}</li>
        ) : (
          <li key={node.path}>
            <details open={active.startsWith(`${node.path}/`) || undefined}>
              <summary className={styles.folder}>{node.name}</summary>
              {branch(node.children)}
            </details>
          </li>
        ),
      )}
    </ul>
  );
  return (
    <nav className={styles.tree} aria-label="Docs">
      {sections.map((section) => (
        <section key={section.label} className={styles.section}>
          <h3 className={`eyebrow ${styles.sectionLabel}`}>{section.label}</h3>
          {section.layout === 'flat' ? (
            <ul className={styles.treeList}>
              {section.docs.map((doc) => (
                <li key={doc.path}>{link(doc.path, doc.title)}</li>
              ))}
            </ul>
          ) : (
            branch(
              fileTree(
                section.docs.map((d) => d.path),
                new Map(),
              ),
            )
          )}
        </section>
      ))}
    </nav>
  );
}
