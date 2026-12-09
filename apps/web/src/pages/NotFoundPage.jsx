import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-slate-500">404 Not Found</p>
      <h1 className="mt-2 text-2xl font-semibold text-slate-100">Page not found</h1>
      <p className="mt-2 max-w-md text-sm text-slate-400">
        The requested route does not exist in this DispatchIQ console.
      </p>
      <Link
        to="/"
        className="mt-6 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800"
      >
        Back to Overview
      </Link>
    </div>
  );
}
