import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useGo, useLoc } from '../nav/useNav';

/** How long typing pauses before the Search text reaches the URL. */
const SEARCH_COMMIT_MS = 200;

/**
 * The Search field. It holds what is typed and commits it after a pause, so a
 * keystroke does not re-derive every view. `labelVisible` false names the
 * field for the accessibility tree only. `onDraft` hears each change of the
 * text in the field, such as an edit or a Back.
 */
export function SearchField({
  className,
  labelVisible = true,
  autoFocus = false,
  onDraft,
  onBlur,
}: {
  className?: string;
  labelVisible?: boolean;
  autoFocus?: boolean;
  onDraft?: (text: string) => void;
  onBlur?: () => void;
}) {
  const committed = useLoc().filters.text;
  const { key } = useLocation();
  const go = useGo();
  const [draft, setDraftState] = useState(committed);
  const setDraft = (text: string) => {
    setDraftState(text);
    onDraft?.(text);
  };
  // The text the URL holds as far as this field knows: its own last commit, or
  // the last text it took from the URL. A URL text that differs is a change
  // made elsewhere, such as Back, and the field takes it.
  const [sent, setSent] = useState(committed);
  // Each navigation, by its key rather than its text: a Back can land on the
  // text last rendered when the commit between was never rendered.
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    if (committed !== sent) {
      setSent(committed);
      setDraft(committed);
    }
  }
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One entry for a search, not one per pause: Back leaves the search, not a word.
  const commit = (text: string) => {
    setSent(text);
    go({ filters: { text } }, { replace: true });
  };
  useEffect(
    () => () => {
      // A field that closes inside the pause must not drop the text.
      if (timer.current === null) return;
      clearTimeout(timer.current);
      go({ filters: { text: latest.current } }, { replace: true });
    },
    [go],
  );
  const input = (
    <input
      type="search"
      value={draft}
      aria-label={labelVisible ? undefined : 'Search'}
      placeholder={labelVisible ? undefined : 'Search'}
      // The field opens on a press of the search button, so the focus goes to it.
      autoFocus={autoFocus}
      onBlur={onBlur}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        latest.current = text;
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          commit(text);
        }, SEARCH_COMMIT_MS);
      }}
    />
  );
  if (!labelVisible) return <span className={className}>{input}</span>;
  return (
    <label className={className}>
      <span>Search</span>
      {input}
    </label>
  );
}
