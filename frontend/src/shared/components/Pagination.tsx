import { pageNumberItems } from "../lib/pageNumbers";

/** Prev/next pager with a "Showing 26–50 of 123" summary. Pure presentation:
 * the caller owns the page number — and either asks the server for that page
 * or slices a loaded list (see shared/hooks/useClientPagination). With
 * `showPageNumbers` it also lists page buttons (collapsed to "Page x of y"
 * on narrow screens). */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  disabled = false,
  noun = "results",
  showPageNumbers = false,
}: {
  /** 1-based. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** e.g. while the next page is loading. */
  disabled?: boolean;
  noun?: string;
  /** Numbered page buttons between Previous and Next. */
  showPageNumbers?: boolean;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  return (
    <nav className="pager" aria-label="Pagination">
      <p className="pager-summary" aria-live="polite">
        {total === 0 ? `No ${noun}` : `Showing ${first}–${last} of ${total} ${noun}`}
      </p>
      {pageCount > 1 && (
        <div className="pager-controls">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onPageChange(page - 1)}
            disabled={disabled || page <= 1}
            aria-label="Previous page"
          >
            ‹ Previous
          </button>
          {showPageNumbers && (
            <ul className="pager-numbers" aria-label="Pages">
              {pageNumberItems(page, pageCount).map((item, index) =>
                item === "gap" ? (
                  <li key={`gap-${index}`} className="pager-gap" aria-hidden="true">
                    …
                  </li>
                ) : (
                  <li key={item}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm pager-number"
                      onClick={() => onPageChange(item)}
                      disabled={disabled}
                      aria-label={`Page ${item}`}
                      aria-current={item === page ? "page" : undefined}
                    >
                      {item}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
          <span className={showPageNumbers ? "pager-page pager-page-compact" : "pager-page"}>
            Page {page} of {pageCount}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onPageChange(page + 1)}
            disabled={disabled || page >= pageCount}
            aria-label="Next page"
          >
            Next ›
          </button>
        </div>
      )}
    </nav>
  );
}
