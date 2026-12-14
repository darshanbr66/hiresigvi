import { useMemo, useState } from "react";

export const DEFAULT_PAGE_SIZE = 10;

/**
 * Pages a list that is already fully loaded (and already searched/filtered),
 * for use with `<Pagination>`. Search and filters therefore always work across
 * the whole list, never just the visible page.
 *
 * The page is clamped to the list: when it shrinks (a delete, a narrower
 * filter) a page past the end shows the last page instead of an empty one.
 * Callers reset to the first page themselves when the search or a filter
 * changes (`setPage(1)` in the change handler).
 */
export function useClientPagination<T>(items: readonly T[], pageSize: number = DEFAULT_PAGE_SIZE) {
  const [requestedPage, setPage] = useState(1);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requestedPage), pageCount);
  const offset = (page - 1) * pageSize;

  const pageItems = useMemo(() => items.slice(offset, offset + pageSize), [items, offset, pageSize]);

  return {
    /** 1-based, always within 1..pageCount. */
    page,
    setPage,
    pageSize,
    pageCount,
    total,
    /** Index in the full list of the first item on this page (for row numbers). */
    offset,
    pageItems,
  };
}
