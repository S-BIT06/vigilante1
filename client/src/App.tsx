import React, { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppShell } from './components/layout/AppShell';
import { RouteTransition } from './components/layout/RouteTransition';
import { OwlIntroOverlay, shouldPlayIntro } from './components/brand/OwlIntroOverlay';
import { GuidedTourOverlay } from './components/ui/GuidedTourOverlay';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { SetupAndReposPage } from './pages/SetupAndReposPage';
import { PreScanPage } from './pages/PreScanPage';
import { StartShiftPage } from './pages/StartShiftPage';
import { DashboardPage } from './pages/DashboardPage';
import { LiveNightPage } from './pages/LiveNightPage';
import { TaskDetailPage } from './pages/TaskDetailPage';
import { PullRequestsPage } from './pages/PullRequestsPage';
import { ReportsPage } from './pages/ReportsPage';
import { DeveloperModePage } from './pages/DeveloperModePage';
import { HelpPage } from './pages/HelpPage';
import { StatePanel } from './components/ui/StatePanel';

// These pages judge passwords, and the word lists for that are far bigger than the rest of the app
const SignupPage = lazy(() => import('./pages/SignupPage').then((m) => ({ default: m.SignupPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const VerifyEmailPage = lazy(() => import('./pages/AuthFlowPages').then((m) => ({ default: m.VerifyEmailPage })));
const ForgotPasswordPage = lazy(() => import('./pages/AuthFlowPages').then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('./pages/AuthFlowPages').then((m) => ({ default: m.ResetPasswordPage })));

const Loading = () => (
  <div className="page">
    <StatePanel loading />
  </div>
);

const RequireAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return <Loading />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
};

const AppRoutes: React.FC<{
  onReplayTour: () => void;
}> = ({ onReplayTour }) => {
  return (
    <RouteTransition>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          <Route
            path="/dashboard"
            element={
              <RequireAuth>
                <DashboardPage />
              </RequireAuth>
            }
          />
          <Route
            path="/setup"
            element={
              <RequireAuth>
                <SetupAndReposPage mode="setup" />
              </RequireAuth>
            }
          />
          <Route
            path="/repositories"
            element={
              <RequireAuth>
                <SetupAndReposPage mode="repositories" />
              </RequireAuth>
            }
          />
          <Route
            path="/prescan"
            element={
              <RequireAuth>
                <PreScanPage />
              </RequireAuth>
            }
          />
          <Route
            path="/night-shifts"
            element={
              <RequireAuth>
                <LiveNightPage />
              </RequireAuth>
            }
          />
          <Route
            path="/night-shifts/new"
            element={
              <RequireAuth>
                <StartShiftPage />
              </RequireAuth>
            }
          />
          <Route
            path="/night-shifts/:shiftId"
            element={
              <RequireAuth>
                <LiveNightPage />
              </RequireAuth>
            }
          />
          <Route
            path="/night-shifts/:shiftId/tasks/:taskId"
            element={
              <RequireAuth>
                <TaskDetailPage />
              </RequireAuth>
            }
          />
          <Route
            path="/pull-requests"
            element={
              <RequireAuth>
                <PullRequestsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/reports"
            element={
              <RequireAuth>
                <ReportsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/developer-mode"
            element={
              <RequireAuth>
                <DeveloperModePage />
              </RequireAuth>
            }
          />
          <Route
            path="/settings"
            element={
              <RequireAuth>
                <SettingsPage onReplayTour={onReplayTour} />
              </RequireAuth>
            }
          />
          <Route
            path="/help"
            element={
              <RequireAuth>
                <HelpPage onReplayTour={onReplayTour} />
              </RequireAuth>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </RouteTransition>
  );
};

const AppFrame: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [tourVisible, setTourVisible] = useState(false);

  useEffect(() => {
    if (user && !user.tourCompleted) {
      setTourVisible(true);
    }
  }, [user]);

  return (
    <>
      {tourVisible && (
        <GuidedTourOverlay
          onClose={() => {
            setTourVisible(false);
            void refreshSession();
          }}
        />
      )}
      <AppShell>
        <AppRoutes onReplayTour={() => setTourVisible(true)} />
      </AppShell>
    </>
  );
};

export const App: React.FC = () => {
  const [showIntro, setShowIntro] = useState<boolean>(() => shouldPlayIntro());

  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <AuthProvider>
          <div className="relative min-h-screen bg-page text-ink">
            {showIntro && <OwlIntroOverlay onDone={() => setShowIntro(false)} />}
            <AppFrame />
          </div>
        </AuthProvider>
      </BrowserRouter>
    </MotionConfig>
  );
};

export default App;
