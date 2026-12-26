import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { apiFetch } from './api.js';
import type { MeResponse } from './api.js';
import { AgencyLayout, ClientPortalLayout, RecruiterLayout } from './components/Layout.js';
import {
  ClientExportsPage,
  ClientJoinersPage,
  ClientSettingsPage,
  ClientWorkerDetailPage,
  ClientWorkersPage,
} from './pages/ClientPortalPages.js';
import { LoginPage } from './pages/LoginPage.js';
import {
  ChangeRequestsPage,
  DashboardPage,
  PayslipsPage,
  PlatformPage,
  QueriesPage,
} from './pages/M6M7Pages.js';
import { ApprovalsPage, RecordDetailPage, RecordsListPage, ReviewPage } from './pages/OperationsPages.js';
import { AttendanceLeavePage, GrievancesPoshPage } from './pages/Phase2Pages.js';
import {
  RecruiterAddWorkerPage,
  RecruiterRecruitsPage,
  RecruiterWaitingPage,
} from './pages/RecruiterPages.js';
import {
  AuditPage,
  ClientControlPanelPage,
  ClientsPage,
  RecruitersPage,
  UsersPage,
} from './pages/SetupPages.js';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

function AppRoutes() {
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => apiFetch<MeResponse>('/api/v1/me'),
  });

  const me = meQuery.data;
  const authed = Boolean(me && (!me.mfaRequired || me.mfaVerified));

  return (
    <Routes>
      <Route
        path="/login"
        element={<LoginPage onSignedIn={async () => { await meQuery.refetch(); }} />}
      />

      {/* Agency Desktop Area */}
      <Route
        path="/dashboard"
        element={authed && me ? <AgencyLayout me={me}><DashboardPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/setup/clients"
        element={authed && me ? <AgencyLayout me={me}><ClientsPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/setup/clients/:id"
        element={authed && me ? <AgencyLayout me={me}><ClientControlPanelPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/setup/recruiters"
        element={authed && me ? <AgencyLayout me={me}><RecruitersPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/setup/users"
        element={authed && me ? <AgencyLayout me={me}><UsersPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/audit"
        element={authed && me ? <AgencyLayout me={me}><AuditPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/review"
        element={authed && me ? <AgencyLayout me={me}><ReviewPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/approvals"
        element={authed && me ? <AgencyLayout me={me}><ApprovalsPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/change-requests"
        element={authed && me ? <AgencyLayout me={me}><ChangeRequestsPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/payslips"
        element={authed && me ? <AgencyLayout me={me}><PayslipsPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/queries"
        element={authed && me ? <AgencyLayout me={me}><QueriesPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/attendance"
        element={authed && me ? <AgencyLayout me={me}><AttendanceLeavePage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/grievances"
        element={authed && me ? <AgencyLayout me={me}><GrievancesPoshPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/platform"
        element={authed && me ? <AgencyLayout me={me}><PlatformPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/records"
        element={authed && me ? <AgencyLayout me={me}><RecordsListPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/records/:id"
        element={authed && me ? <AgencyLayout me={me}><RecordDetailPage /></AgencyLayout> : <Navigate to="/login" replace />}
      />

      {/* Recruiter Mobile PWA Area */}
      <Route
        path="/r/add"
        element={authed && me ? <RecruiterLayout me={me}><RecruiterAddWorkerPage /></RecruiterLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/r/records/:id/waiting"
        element={authed && me ? <RecruiterLayout me={me}><RecruiterWaitingPage /></RecruiterLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/r/recruits"
        element={authed && me ? <RecruiterLayout me={me}><RecruiterRecruitsPage /></RecruiterLayout> : <Navigate to="/login" replace />}
      />

      {/* Client HR Portal */}
      <Route
        path="/client/joiners"
        element={authed && me ? <ClientPortalLayout me={me}><ClientJoinersPage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/client/workers"
        element={authed && me ? <ClientPortalLayout me={me}><ClientWorkersPage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/client/workers/:id"
        element={authed && me ? <ClientPortalLayout me={me}><ClientWorkerDetailPage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/client/attendance"
        element={authed && me ? <ClientPortalLayout me={me}><AttendanceLeavePage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/client/exports"
        element={authed && me ? <ClientPortalLayout me={me}><ClientExportsPage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />
      <Route
        path="/client/settings"
        element={authed && me ? <ClientPortalLayout me={me}><ClientSettingsPage /></ClientPortalLayout> : <Navigate to="/login" replace />}
      />

      <Route path="*" element={<Navigate to={authed ? '/dashboard' : '/login'} replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
