/**
 * Decides whether an in-memory failure snapshot may be shown for the active project.
 * A snapshot from another project stays stored. It is not presented and not overwritten.
 */
export function selectStoredFailureSnapshot<T extends { projectKey?: string }>(
  stored: T | undefined,
  activeKey: string | undefined,
): { present: T | undefined; mayReplaceStored: boolean } {
  if (!activeKey) {
    return { present: stored, mayReplaceStored: !stored };
  }
  if (stored?.projectKey === activeKey) {
    return { present: stored, mayReplaceStored: false };
  }
  return { present: undefined, mayReplaceStored: !stored };
}
