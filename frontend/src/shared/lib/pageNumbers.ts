/** The page buttons to show: every page when there are few, otherwise the
 * first, the last and the current page's neighbours, with gaps ("gap") as
 * ellipses — e.g. 1 … 4 5 6 … 12. */
export function pageNumberItems(page: number, pageCount: number): (number | "gap")[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const start = Math.max(2, Math.min(page - 1, pageCount - 4));
  const end = Math.min(pageCount - 1, Math.max(page + 1, 5));
  const items: (number | "gap")[] = [1];
  if (start > 2) items.push("gap");
  for (let n = start; n <= end; n += 1) items.push(n);
  if (end < pageCount - 1) items.push("gap");
  items.push(pageCount);
  return items;
}
