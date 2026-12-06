import type { DocumentVersion } from '../protocol/documents';
import { clockTime } from '../protocol/time';
import { describeDocumentStatus } from '../selectors/status';
import { Menu } from '../ui/Menu';
import { useNow } from '../ui/useNow';

/**
 * The version in a document's meta line, as a menu of its stored versions, newest first:
 * `Version 3`, then `approved · 12 Nov`. Picking the latest is `undefined`, so the tab
 * follows the versions to come.
 */
export function VersionPicker({
  versions,
  shown,
  onPick,
}: {
  versions: readonly DocumentVersion[];
  shown: number;
  onPick: (version: number | undefined) => void;
}) {
  const latest = versions.at(-1)?.version;
  const now = useNow();
  return (
    <Menu
      label="Version"
      text={`version ${shown}`}
      groups={[
        {
          items: [...versions].reverse().map((v) => ({
            label: `Version ${v.version}`,
            icon: v.version === shown ? 'check' : undefined,
            detail: `${describeDocumentStatus(v.reviewStatus)} · ${clockTime(v.createdAt, now)}`,
            onSelect: () => onPick(v.version === latest ? undefined : v.version),
          })),
        },
      ]}
    />
  );
}
