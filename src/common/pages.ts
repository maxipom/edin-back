/**
 * The page of a list to show: the last one when they ask for one that no
 * longer exists, and the first one of an empty list.
 */
export const shownPage = (
  asked: number | undefined,
  pageSize: number,
  total: number,
): number => Math.min(asked ?? 1, Math.max(1, Math.ceil(total / pageSize)));
