/** Budget for theory-row `list-tests`. The execution path does not list tests. */
export const DISCOVER_LIST_TIMEOUT_MS = 15_000;

/**
 * Terminal line when the Gherkin scope has nothing to run.
 * No `list-tests` process is involved.
 */
export const EMPTY_GHERKIN_DISCOVER_LINE =
  "Discover: listed=- gherkin=0 · hint=empty_gherkin_scope";
