import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';
import { ErrorBoundary } from './components/StateViews.jsx';
import { AuthProvider } from './context/AuthContext.jsx';
import { ToastProvider } from './context/ToastContext.jsx';
import { AdminMetricsPage } from './pages/AdminMetricsPage.jsx';
import { AdminWorkersPage } from './pages/AdminWorkersPage.jsx';
import { ApiKeysPage } from './pages/ApiKeysPage.jsx';
import { DeadLetterPage } from './pages/DeadLetterPage.jsx';
import { JobDetailPage } from './pages/JobDetailPage.jsx';
import { JobsPage } from './pages/JobsPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { NotFoundPage } from './pages/NotFoundPage.jsx';
import { OverviewPage } from './pages/OverviewPage.jsx';
import { RegisterPage } from './pages/RegisterPage.jsx';
import { UnauthorizedPage } from './pages/UnauthorizedPage.jsx';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/unauthorized" element={<UnauthorizedPage />} />

      <Route element={<ProtectedRoute />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/jobs" element={<JobsPage />} />
          <Route path="/jobs/:jobId" element={<JobDetailPage />} />
          <Route path="/dead-letter" element={<DeadLetterPage />} />
          <Route path="/api-keys" element={<ApiKeysPage />} />
        </Route>
      </Route>

      <Route element={<ProtectedRoute allowedRoles={['ADMIN']} />}>
        <Route element={<AppShell />}>
          <Route path="/admin/metrics" element={<AdminMetricsPage />} />
          <Route path="/admin/workers" element={<AdminWorkersPage />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
