// The media queries of the three layouts. A plain module, so the `nav/` State layer can read
// them without a React hook module.

/**
 * The narrow layout: up to 839px wide, or a short touch screen such as a phone
 * in landscape. `docs/dev/orchestrator-ui.md`, "Layouts", says why. The CSS reads the same
 * strings as custom media from `styles/media.css`, and
 * `styles/mediaQueries.test.ts` holds the two copies equal.
 */
export const NARROW_QUERY =
  '(max-width: 839px), (pointer: coarse) and (max-width: 959px) and (max-height: 539px)';

/** Every viewport the narrow query does not match: `--not-narrow` in CSS. */
export const NOT_NARROW_QUERY =
  'not ((max-width: 839px) or ((pointer: coarse) and (max-width: 959px) and (max-height: 539px)))';

/** The widest viewport that still reads as medium. Below 1600px a main view and the panel do not both fit. */
export const MEDIUM_QUERY = '(max-width: 1599px)';

/** The medium layout: `--medium-not-narrow` in CSS. */
export const MEDIUM_NOT_NARROW_QUERY = `${MEDIUM_QUERY} and (${NOT_NARROW_QUERY})`;
