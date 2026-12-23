/** Provider receipt operations of the producer check, kept free of dependencies for the execution tier. */

/** The official-site lookup by producer name. */
export const PRODUCER_SITE_LOOKUP_OPERATION = "lookup_producer_official_sites";
/** The paid title search on a producer's site. */
export const PRODUCER_TITLE_SEARCH_OPERATION = "search_producer_title";
/** Requests of the producer check, which starts after delivery. */
export const PRODUCER_CHECK_OPERATIONS: ReadonlyArray<string> = [
    PRODUCER_SITE_LOOKUP_OPERATION,
    PRODUCER_TITLE_SEARCH_OPERATION,
];
