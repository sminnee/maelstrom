// The docs pages, read from the repository's markdown at build time. See lib/docs.mjs.
// The dev server does not watch the markdown (see eleventy.config.js): restart `site` after a
// doc edit.
import { fileURLToPath } from 'node:url';
import { loadDocs } from '../../lib/docs.mjs';
import docOrder from './docOrder.js';
import site from './site.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

export default () => loadDocs(repoRoot, docOrder, site.repo);
