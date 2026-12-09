export function Pagination({ page, totalPages, totalItems, limit, onPageChange }) {
  if (!totalPages && totalItems === 0) {
    return null;
  }

  const safeTotalPages = Math.max(1, totalPages || 1);
  const start = totalItems === 0 ? 0 : (page - 1) * limit + 1;
  const end = Math.min(totalItems, page * limit);

  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 px-4 py-3 text-xs text-slate-400"
    >
      <span>
        Showing <strong className="font-medium text-slate-200">{start}</strong>–
        <strong className="font-medium text-slate-200">{end}</strong> of{' '}
        <strong className="font-medium text-slate-200">{totalItems}</strong>
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="rounded-md border border-slate-700/90 bg-slate-900 px-3 py-1.5 font-medium text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Previous
        </button>
        <span className="px-1 font-mono text-slate-300">
          Page {page} / {safeTotalPages}
        </span>
        <button
          type="button"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(page + 1)}
          className="rounded-md border border-slate-700/90 bg-slate-900 px-3 py-1.5 font-medium text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </nav>
  );
}
