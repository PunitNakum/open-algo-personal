/*
 * The hairline, micro label and panel inset classes, and the mark for a value
 * the server did not send, defined once so pages that use them draw alike. A
 * family's own style module may re-export them beside its classes.
 */

/**
 * A hairline that turns dashed in Analyzer. It sets --tw-border-style rather
 * than border-style, so a page's own border-dashed still wins. Add the border
 * side and colour on the element.
 */
export const RULE = '[--tw-border-style:var(--rule-style)]'

/** The same hairline in the line colour. Add the border side on the element. */
export const RULE_LINE = 'border-line [--tw-border-style:var(--rule-style)]'

/**
 * The label over figures, fields and columns: 12px medium text in text-2, in
 * the words' own sentence case. Spaced capitals made every panel shout, so a
 * label now reads as a quiet caption under the value's weight.
 */
export const MICRO = 'text-xs leading-4 font-medium text-text-2'

/** The side inset of a band, a panel header or a row: 12px below 1280, 16px from there. */
export const INSET = 'px-3 xl:px-4'

/** What a figure reads when the server did not send it. */
export const MISSING = '--'

/**
 * A page laid out as cards: the page keeps its own inset and spaces its
 * sections apart, so no two panels share a hairline.
 */
export const PAGE_STACK = 'flex min-w-0 flex-col gap-4 p-3 md:p-4 xl:gap-5 xl:p-5'

/** One card of a PAGE_STACK page: rounded, outlined and lifted off the panel. */
export const SURFACE_CARD = 'bg-surface rounded-xl border border-line shadow-card'
