import type { SystemVersion } from '../api/system';

/** The release that runs, as a host row says it: its tag, or "development build". */
export function versionWords(version: SystemVersion | null): string {
  return version ? version.tag : 'development build';
}

/** The commit of the release, as the version line says it beside the tag. */
export function commitWords({ commit, dirty }: SystemVersion): string {
  return `${commit.slice(0, 12)}${dirty ? ', dirty' : ''}`;
}
