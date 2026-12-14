import { Button } from "./Button";

interface PaginationBarProps {
  page: number;
  perPage: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  itemLabel?: string;
}

/**
 * Consistent operations-console pagination bar shared across paginated lists.
 */
export function PaginationBar({
  page,
  perPage,
  total,
  onPageChange,
  itemLabel = "items",
}: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  if (total === 0 || totalPages <= 1) return null;

  const start = (page - 1) * perPage + 1;
  const end = Math.min(total, page * perPage);

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-slate-800 pt-3 text-xs text-slate-400"
    >
      <p className="font-mono tabular-nums">
        Showing {start}–{end} of {total} {itemLabel} (page {page} of {totalPages})
      </p>
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
