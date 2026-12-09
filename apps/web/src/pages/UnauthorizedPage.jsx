import { Link } from 'react-router-dom';

export function UnauthorizedPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
      <p className="font-mono text-xs uppercase tracking-widest text-rose-400">403 Forbidden</p>
      <h1 className="mt-2 text-2xl font-semibold text-slate-100">Administrator access required</h1>
      <p className="mt-2 max-w-md text-sm text-slate-400">
        Your current account does not have permission to view platform-wide metrics or worker
        cluster administration.
      </p>
      <Link
        to="/"
        className="mt-6 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500"
      >
        Return to Overview
      </Link>
    </div>
  );
}
