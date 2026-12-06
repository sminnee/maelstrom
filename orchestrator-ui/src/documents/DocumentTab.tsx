import { useCallback, useEffect, useRef, useState } from 'react';
import type { Comment } from '../protocol/documents';
import {
  useAddComment,
  useApproveDocument,
  useArchiveDocument,
  useDismissReview,
  useDocument,
  useRequestChanges,
  useResolveComment,
} from '../api/documents';
import { ApiError } from '../api/http';
import { useWorld } from '../api/useWorld';
import { DecisionCard } from '../decisions/DecisionCard';
import { LaterRow } from '../decisions/LaterRow';
import { HEADING_ID_PREFIX, Markdown } from '../markdown/Markdown';
import { phaseForTask, phaseLabel } from '../protocol/phase';
import { groupOf, reviewLaterKey } from '../selectors/documents';
import { agentsByTask } from '../selectors/graph';
import type { DocumentRow } from '../selectors/world';
import { describeDocumentStatus } from '../selectors/status';
import { documentTab, sessionTab } from '../selectors/tabs';
import { PanelLink } from '../shell/PanelLink';
import { ScreenSheet } from '../shell/ScreenChrome';
import { useScreenChrome } from '../shell/screenChromeContext';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useGo } from '../nav/useNav';
import { CommentMargin } from './comments/CommentMargin';
import { applyHighlights } from './comments/highlights';
import { useSelectionComment } from './comments/useSelectionComment';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { TaskId } from '../ui/meta/TaskId';
import { useExpandableClamp } from '../ui/useExpandableClamp';
import { useAppStore } from '../store/store';
import type { DocumentKind } from '../protocol/documents';
import { Outline } from './Outline';
import { ReferencedBy } from './ReferencedBy';
import { ReviewActions } from './ReviewActions';
import { VersionPicker } from './VersionPicker';
import styles from './DocumentTab.module.css';

/**
 * The server serves no comments yet, so the margin holds none: the composer
 * stays, and its button says the server does not do that yet.
 */
const NO_COMMENTS: Comment[] = [];

/** A document's kind, as its meta line and its outline name it. */
const KIND_WORDS: Record<DocumentKind, string> = {
  plan: 'Plan',
  tasks: 'Task set',
  pr: 'PR',
  review: 'Review',
  verification: 'Verification',
  other: 'Document',
};

/** About how long the text takes to read, at 230 words a minute. */
function readingTime(markdown: string): string {
  const words = markdown.split(/\s+/).filter(Boolean).length;
  return `${Math.max(1, Math.round(words / 230))} min read`;
}

/**
 * A rendered document, its comment margin, its review actions, and any
 * question its agent asks. With `version` it shows that earlier version, read
 * only; with none it shows the latest and follows new ones. With `fragment`
 * it scrolls to that heading.
 */
export function DocumentTab({
  documentId,
  version,
  fragment,
}: {
  documentId: string;
  version?: number;
  fragment?: string;
}) {
  const addComment = useAddComment();
  const resolveComment = useResolveComment();
  const approveDocument = useApproveDocument();
  const requestChanges = useRequestChanges();
  const dismissReview = useDismissReview();
  const archiveDocument = useArchiveDocument();
  const go = useGo();
  const { world } = useWorld();
  const document = useDocument(documentId, version);
  const doc = document.data;
  const task = doc ? world.tasks[doc.taskId] : undefined;
  const agent = doc ? world.agents[doc.agentId] : undefined;
  const body = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const later = useAppStore((s) => s.ui.later);
  const review = useAppStore((s) => s.review);
  const narrow = useLayoutMode() === 'narrow';
  // The dock stays in the body: it is the terminal act.
  const chrome = useScreenChrome();
  const { selection, pending, startComment, clear } = useSelectionComment(
    body,
    doc?.markdown ?? '',
  );

  const pendingAnchor = pending?.anchor ?? null;

  useEffect(() => {
    if (!body.current) return;
    return applyHighlights(body.current, NO_COMMENTS, pendingAnchor);
    // Re-run when the pending anchor or the rendered text changes.
  }, [pendingAnchor, doc?.markdown]);

  // A fragment no heading of this version has: the note says so, quietly.
  const [missing, setMissing] = useState<string | null>(null);
  const scrollTo = useCallback((target: string) => {
    const heading = body.current?.querySelector(`#${CSS.escape(HEADING_ID_PREFIX + target)}`);
    heading?.scrollIntoView({ block: 'start' });
    setMissing(heading ? null : target);
  }, []);
  useEffect(() => {
    if (fragment) scrollTo(fragment);
    // Again when the shown version, and so the rendered body, changes.
  }, [fragment, doc?.markdown, scrollTo]);

  /** Show `place` in this tab: a version, a fragment, or the latest with neither. */
  const show = (place: { version?: number; fragment?: string }) =>
    go({ panel: documentTab(documentId, place) }, { replace: true });

  // Narrowed, so the dock's `DecisionCard` branch keeps a defined agent.
  const waiting = agent !== undefined && agent.pendingRequestIds.length > 0 ? agent : null;
  // Each wait put aside with Answer later: the dock folds to one row.
  const waitingAside = !!waiting && waiting.pendingRequestIds.every((id) => later.includes(id));
  const phase = task ? phaseForTask(task, agentsByTask(world).get(task.id)) : null;
  const created = approveDocument.data?.taskIds;
  // The list row carries the group; the detail may be a version behind it.
  const row = world.documents[documentId];
  // A superseded document left its group, so it stands alone.
  const members = row && row.status !== 'superseded' ? groupOf(world, row) : [];

  if (!doc) {
    const gone = document.error instanceof ApiError && document.error.code === 'unknown_id';
    return (
      <div className={styles.empty} role={document.isError ? 'alert' : undefined}>
        {gone && version !== undefined ? (
          <>
            This document has no version {version}.{' '}
            <AppButton variant="link" onClick={() => show({ fragment })}>
              show latest
            </AppButton>
          </>
        ) : gone ? (
          `Document ${documentId} is gone.`
        ) : document.isError ? (
          <>
            Could not load the document: {document.error.message}{' '}
            <AppButton icon={actionIcon('retry')} onClick={() => document.refetch()}>
              Retry
            </AppButton>
          </>
        ) : (
          'Loading…'
        )}
      </div>
    );
  }

  const latest = doc.versions.at(-1)?.version ?? doc.version;
  // An earlier version is read only: no dock, no comment, no decision.
  const earlier = version !== undefined && version !== latest;

  const header = (
    <header className={styles.header}>
      <h2 className={`${styles.title} wrap`}>{doc.title}</h2>
      <div className={styles.meta} data-testid="document-meta">
        <span>{KIND_WORDS[doc.kind]}</span>
        <span aria-hidden>·</span>
        <TaskId id={task?.notebookId ?? doc.taskId} />
        {phase && <span className={styles.phase}>{phaseLabel(phase)}</span>}
        <span aria-hidden>·</span>
        {doc.versions.length > 1 ? (
          <VersionPicker
            versions={doc.versions}
            shown={doc.version}
            onPick={(picked) => show({ version: picked, fragment })}
          />
        ) : (
          <span>version {doc.version}</span>
        )}
        <span aria-hidden>·</span>
        <span>{describeDocumentStatus(doc.status)}</span>
        <span aria-hidden>·</span>
        <span>{readingTime(doc.markdown)}</span>
        <span className={styles.tools}>
          {agent && (
            <PanelLink tab={sessionTab(agent.id)} className={styles.sessionLink}>
              Session
            </PanelLink>
          )}
          {doc.ref !== null && (
            <AppButton
              variant="quiet"
              size="small"
              icon={actionIcon(doc.archived ? 'reopen' : 'archive')}
              disabled={archiveDocument.isPending}
              onClick={() => archiveDocument.mutateAsync({ documentId, archived: !doc.archived })}
            >
              {doc.archived ? 'Unarchive' : 'Archive'}
            </AppButton>
          )}
        </span>
      </div>
      {earlier && (
        <p className={styles.note} data-testid="earlier-version">
          Earlier version —{' '}
          <AppButton variant="link" onClick={() => show({ fragment })}>
            show latest
          </AppButton>
        </p>
      )}
      {missing && missing === fragment && (
        <p className={styles.note} data-testid="missing-fragment">
          No heading #{missing} in this version
        </p>
      )}
      {members.length > 1 && (
        <SiblingNav title={row!.group.title} members={members} documentId={documentId} />
      )}
    </header>
  );
  const goTo = (target: string) => {
    show({ version, fragment: target });
    scrollTo(target);
  };
  return (
    <div className={styles.document} data-testid="document-tab">
      {chrome && <ScreenSheet>{header}</ScreenSheet>}
      <div className={styles.cols}>
        {!narrow && (
          <Outline
            body={scroller}
            source={doc.markdown}
            title={`In this ${KIND_WORDS[doc.kind].toLowerCase()}`}
            onPick={goTo}
          />
        )}
        <div className={styles.body} ref={scroller}>
          <div className={styles.column}>
            {!chrome && header}
            <div ref={body} data-testid="document-body">
              <Markdown source={doc.markdown} className={styles.prose} headingIds />
            </div>
            {doc.ref !== null && (
              <ReferencedBy
                documentId={documentId}
                ownerTaskId={doc.taskId}
                links={doc.links}
                fragments={doc.fragments}
                onShowFragment={goTo}
              />
            )}
          </div>
        </div>
        {/* The margin is a column beside the prose, which on a phone would leave the
            document unreadable. It draws no comment today — the server serves none — so
            hiding it loses nothing. */}
        {!narrow && !earlier && (
          <CommentMargin
            comments={NO_COMMENTS}
            selection={selection}
            pending={pending}
            onStart={startComment}
            onCancel={clear}
            onAdd={async (anchor, text) => {
              await addComment.mutateAsync({
                documentId,
                version: doc.version,
                anchor,
                body: text,
              });
              clear();
            }}
            onResolve={(commentId) => resolveComment.mutateAsync({ documentId, commentId })}
          />
        )}
      </div>
      {/* One dock, below the document, whoever is waiting. An agent's own wait
          answers the agent, never the document — see `orchestrator-server.md`,
          "Commands". */}
      {!earlier && (
        <div
          className={styles.dock}
          data-waiting={(waiting && !waitingAside) || undefined}
          data-testid="review-dock"
        >
          {waiting && waitingAside ? (
            <LaterRow
              variant="dock"
              kind="Waits"
              words={waiting.waitingOn}
              onReview={() => waiting.pendingRequestIds.forEach((id) => review(id))}
            />
          ) : waiting ? (
            <DecisionCard agent={waiting} variant="dock" inDocumentId={documentId} />
          ) : (
            <ReviewActions
              // A new version is a new review: a failure on the last one offers no Dismiss.
              key={`${doc.id}:${doc.version}`}
              doc={doc}
              members={Math.max(members.length, 1)}
              unresolved={0}
              laterKey={reviewLaterKey(row?.group.id ?? doc.id, doc.version)}
              onApprove={() => approveDocument.mutateAsync({ documentId, version: doc.version })}
              onRequestChanges={(summary) =>
                requestChanges.mutateAsync({ documentId, version: doc.version, summary })
              }
              onDismiss={() => dismissReview.mutateAsync({ documentId })}
            />
          )}
        </div>
      )}
      {/* Approving a task set writes to the notebook, so say what it wrote.
          An approve that reports nothing reads as one that did nothing. The
          tasks are not launched: approving a plan and starting work are two
          decisions, and the task list already offers Launch. */}
      {!!created?.length && (
        <div className={styles.created} data-testid="created-tasks">
          Created {created.length === 1 ? '1 task' : `${created.length} tasks`}:{' '}
          {created.join(', ')}
        </div>
      )}
    </div>
  );
}

/**
 * The other members of the review group. In a narrow panel the list clamps to
 * the counter and two members, and a tap on it expands it.
 */
function SiblingNav({
  title,
  members,
  documentId,
}: {
  title: string;
  members: DocumentRow[];
  documentId: string;
}) {
  const { expanded, clamped, collapse, bodyProps } = useExpandableClamp([
    members.length,
    documentId,
  ]);
  return (
    <nav aria-label={title} className={styles.siblings}>
      <div className={styles.siblingsBody} data-clamped={clamped || undefined} {...bodyProps}>
        <span>
          {members.findIndex((d) => d.id === documentId) + 1} of {members.length}
        </span>
        {members
          .filter((d) => d.id !== documentId)
          .map((d) => (
            <PanelLink key={d.id} tab={documentTab(d.id)} className={styles.siblingLink}>
              <span className="truncate" title={d.title}>
                {d.title}
              </span>
            </PanelLink>
          ))}
      </div>
      {expanded && (
        <AppButton
          variant="link"
          className={styles.siblingsMore}
          aria-controls={bodyProps.id}
          onClick={collapse}
        >
          Show less
        </AppButton>
      )}
    </nav>
  );
}
