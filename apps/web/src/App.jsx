// apps/web/src/App.jsx

/**
 * @file App.jsx
 * @description Root React component for the DispatchIQ web application.
 *
 * This initial shell verifies the React, Vite, and Tailwind foundation before
 * routing, authentication, API integration, and dashboard features are added.
 */

export function App() {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <section className="mx-auto flex min-h-screen max-w-6xl items-center px-6 py-16">
        <div className="max-w-2xl">
          <p className="mb-4 text-sm font-semibold uppercase tracking-[0.24em] text-indigo-400">
            Distributed Job Orchestration
          </p>

          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">DispatchIQ</h1>

          <p className="mt-6 max-w-xl text-base leading-7 text-slate-400 sm:text-lg">
            Monitor asynchronous jobs, worker health, retries, and execution reliability from one
            operational dashboard.
          </p>

          <div className="mt-8 flex flex-wrap gap-3">
            <span className="rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300">
              Job Management
            </span>

            <span className="rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300">
              Worker Monitoring
            </span>

            <span className="rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300">
              Retry & Dead Letter
            </span>
          </div>
        </div>
      </section>
    </main>
  );
}
