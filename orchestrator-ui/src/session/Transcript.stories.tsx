import type { Story } from '@ladle/react';
import { QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { createApiClient } from '../api/http';
import { MemoryNav } from '../nav/MemoryNav';
import { Markdown } from '../markdown/Markdown';
import {
  imageReads,
  quietTranscript,
  quietShort,
  quietBlockElements,
  settledQuestions,
  openQuestion,
  ledgerRun,
  markdownSample,
  milestoneRun,
  mixedTranscript,
  partialTranscript,
} from './transcript.fixture';
import { Transcript } from './Transcript';

export default { title: 'Session / Transcript' };

/**
 * The panel is resizable, so its width is the variable that matters most: the
 * transcript's own container query re-cuts the time gutter under 30rem. Every
 * story draws in a panel-shaped column rather than the full page.
 */
function Panel({ width = 460, children }: { width?: number; children: React.ReactNode }) {
  return (
    <div
      style={{
        width,
        maxWidth: '100%',
        height: '100vh',
        overflow: 'auto',
        borderLeft: '1px solid var(--border)',
        background: 'var(--bg)',
      }}
    >
      <MemoryNav>{children}</MemoryNav>
    </div>
  );
}

/** Prose against tool calls — the rank the panel is built on. */
export const Mixed: Story = () => (
  <Panel>
    <Transcript items={mixedTranscript} truncatedBefore={false} />
  </Panel>
);

/**
 * Image `Read` cards. Open each: the first shows the picture under a "changed"
 * note (the data URL does not match its hash), the second says why it has none.
 */
export const ImageReads: Story = () => {
  // The fixture's URL is a data URL, so the real client fetches it with no server.
  const [{ api, queryClient }] = useState(() => ({
    api: createApiClient(),
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  }));
  return (
    <ApiProvider api={api} queryClient={queryClient}>
      <Panel>
        <Transcript items={imageReads} truncatedBefore={false} />
      </Panel>
    </ApiProvider>
  );
};

/**
 * A partial message at the tail.
 *
 * Check: the caret sits at the end of the last list item and not on a line of
 * its own, and it reads as "more is coming" without competing with the prose.
 */
export const Partial: Story = () => (
  <Panel>
    <Transcript items={partialTranscript} truncatedBefore={false} />
  </Panel>
);

/**
 * The milestone bar between work either side of it.
 *
 * Check: it reads as a boundary and not as an alert, the `--ok` rule is
 * visible without competing with an amber attention prompt, and the flagged
 * name sits a register below the lit one.
 */
export const Milestones: Story = () => (
  <Panel>
    <Transcript items={milestoneRun} truncatedBefore={false} />
  </Panel>
);

/**
 * At panel minimum the bar is a flex rule with `::before`/`::after`, so the
 * rules shrink and the label must still read. jsdom computes no layout, so
 * this is the only place that can be judged.
 */
export const MilestonesNarrow: Story = () => (
  <Panel width={360}>
    <Transcript items={milestoneRun} truncatedBefore={false} />
  </Panel>
);

/** A run of calls should read as one block, not as ruled paper. */
export const LedgerRun: Story = () => (
  <Panel>
    <Transcript items={ledgerRun} truncatedBefore={false} />
  </Panel>
);

/** The truncation note must not sit flush against the first row, or blur into the button below it. */
export const Truncated: Story = () => (
  <Panel>
    <Transcript items={mixedTranscript.slice(0, 4)} truncatedBefore hiddenCount={120} />
  </Panel>
);

/** Below 30rem the gutter collapses and the mark moves above the row. */
export const Narrow: Story = () => (
  <Panel width={360}>
    <Transcript items={mixedTranscript} truncatedBefore={false} />
  </Panel>
);

/** A wide panel: the measure must cap the prose rather than let it run. */
export const Wide: Story = () => (
  <Panel width={900}>
    <Transcript items={mixedTranscript} truncatedBefore={false} />
  </Panel>
);

/**
 * The two ranks of prose. The question this story answers is whether the
 * quiet run reads as quiet or as unreadable — check both schemes, and check
 * the user's turn still holds full rank against its accent wash.
 */
export const QuietBlocks: Story = () => (
  <Panel>
    <Transcript items={quietTranscript} truncatedBefore={false} />
  </Panel>
);

/** The quiet run at the narrow break, where 13px muted is hardest to read. */
export const QuietBlocksNarrow: Story = () => (
  <Panel width={360}>
    <Transcript items={quietTranscript} truncatedBefore={false} />
  </Panel>
);

/** Every markdown element at panel width, which is where the ramp is judged. */
export const Prose: Story = () => (
  <Panel width={720}>
    <div style={{ padding: 16 }}>
      <Markdown source={markdownSample} />
    </div>
  </Panel>
);

/** A quiet block long enough to clamp: does the fade read as "there is more", or as a bug? */
export const QuietClamped: Story = () => (
  <Panel>
    <Transcript items={quietTranscript} truncatedBefore={false} />
  </Panel>
);

/**
 * A quiet block opening with a heading, list, fence and table in turn — the
 * highest-risk case, since a `max-height` clamp cannot know where a block
 * boundary falls.
 */
export const QuietBlockElements: Story = () => (
  <Panel>
    <Transcript items={quietBlockElements} truncatedBefore={false} />
  </Panel>
);

/** A one-line quiet block: the clamp must offer no control here. */
export const QuietShort: Story = () => (
  <Panel>
    <Transcript items={quietShort} truncatedBefore={false} />
  </Panel>
);

/**
 * Quiet prose inside an open `skill` row, on `--bg-sunken`. Point a contrast
 * tool at this one in the light scheme — `--fg-faint` on `--bg-sunken` is
 * 4.15:1 there, under AA, which is why `.skill[open]` re-points
 * `--fg-recessed` to `--fg-muted`.
 */
export const QuietOnSunken: Story = () => (
  <Panel>
    <Transcript
      truncatedBefore={false}
      items={[
        {
          id: 'skill-1',
          ts: '',
          type: 'skill',
          skill: 'mael',
          markdown:
            '<user-attention low>\nQuiet prose inside a skill body, on the sunken ground the open row sets. Long enough to clamp and show the fade against that ground rather than the panel background.',
        },
      ]}
    />
  </Panel>
);

/** The three gaps end to end. If a seam's rank cannot be named by looking at it, there are too many. */
export const Clustered: Story = () => (
  <Panel>
    <Transcript items={ledgerRun} truncatedBefore={false} />
  </Panel>
);

/** Answered, stale and a real user turn together, so the two washes compare directly. */
export const SettledQuestion: Story = () => (
  <Panel>
    <Transcript items={settledQuestions} truncatedBefore={false} />
  </Panel>
);

const settle = () => Promise.resolve();

/**
 * The open prompt's action row.
 *
 * Check: Decline sits at the row's right end, apart from the primary button,
 * and its menu opens inside the panel.
 */
export const OpenQuestion: Story = () => (
  <Panel>
    <Transcript
      items={openQuestion}
      truncatedBefore={false}
      handlers={{ onAnswer: settle, onDecline: settle, onDeclineAndStop: settle }}
    />
  </Panel>
);

/** The same row at the panel's minimum width. */
export const OpenQuestionNarrow: Story = () => (
  <Panel width={280}>
    <Transcript
      items={openQuestion}
      truncatedBefore={false}
      handlers={{ onAnswer: settle, onDecline: settle, onDeclineAndStop: settle }}
    />
  </Panel>
);
