import React from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { apiFetch } from '../api.js';
import type { MeResponse } from '../api.js';

export function StatusChip({
  tone,
  children,
}: {
  tone: 'ok' | 'warn' | 'bad' | 'mute';
  children: React.ReactNode;
}) {
  return <span className={`chip ${tone}`}>{children}</span>;
}

export function AgencyLayout({
  me,
  children,
}: {
  me: MeResponse;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const roles = me.user.roles;
  const isAdmin = roles.includes('admin');
  const isHr = roles.includes('hr');
  const isApprover = roles.includes('approver');

  const handleLogout = async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    navigate('/login');
  };

  const initials = me.user.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div>
      <header className="app-header">
        <div className="app-header-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <span style={{ fontSize: 22, fontWeight: 800 }}>Saathi</span>
            <span
              style={{
                padding: '6px 12px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.14)',
                fontSize: 13.5,
                fontWeight: 600,
              }}
            >
              OM Group
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 13.5, opacity: 0.9 }}>{me.user.name}</span>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: '#fff',
                color: '#075e54',
                display: 'grid',
                placeItems: 'center',
                fontWeight: 800,
                fontSize: 12.5,
              }}
            >
              {initials}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              style={{
                background: 'rgba(255,255,255,0.14)',
                border: '1px solid rgba(255,255,255,0.3)',
                color: '#fff',
                borderRadius: 8,
                padding: '6px 10px',
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              Sign out
            </button>
          </div>
        </div>
        <nav className="app-nav">
          <NavLink to="/dashboard">Onboarding</NavLink>
          <NavLink to="/records">Records</NavLink>
          {(isApprover || isAdmin || isHr) && <NavLink to="/approvals">Approvals</NavLink>}
          {(isAdmin || isHr) && <NavLink to="/review">Review</NavLink>}
          {(isApprover || roles.includes('payroll') || isAdmin || isHr) && <NavLink to="/change-requests">Change requests</NavLink>}
          {roles.includes('payroll') && <NavLink to="/payslips">Payslips</NavLink>}
          {(isAdmin || isHr) && <NavLink to="/queries">Queries</NavLink>}
          {(isAdmin || isHr) && <NavLink to="/attendance">Attendance &amp; Leave</NavLink>}
          {(isAdmin || isHr) && <NavLink to="/grievances">Grievances &amp; POSH</NavLink>}
          {isAdmin && <NavLink to="/setup/clients">Clients and setup</NavLink>}
          {isAdmin && <NavLink to="/setup/recruiters">Recruiters</NavLink>}
          {isAdmin && <NavLink to="/setup/users">Users</NavLink>}
          {isAdmin && <NavLink to="/audit">Audit</NavLink>}
          {roles.includes('platform_admin') && <NavLink to="/platform">Platform</NavLink>}
        </nav>
      </header>
      <main className="page-main">{children}</main>
    </div>
  );
}

export function ClientPortalLayout({
  me,
  clientLabel,
  children,
}: {
  me: MeResponse;
  clientLabel?: string;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const handleLogout = async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    navigate('/login');
  };

  return (
    <div>
      <header className="app-header">
        <div className="app-header-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <span style={{ fontSize: 22, fontWeight: 800 }}>Saathi</span>
            <span style={{ fontSize: 14, opacity: 0.92 }}>
              {clientLabel ?? 'Client HR Portal · via OM Group'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 13.5 }}>{me.user.name}</span>
            <button
              type="button"
              onClick={handleLogout}
              style={{
                background: 'rgba(255,255,255,0.14)',
                border: '1px solid rgba(255,255,255,0.3)',
                color: '#fff',
                borderRadius: 8,
                padding: '6px 10px',
                cursor: 'pointer',
              }}
            >
              Sign out
            </button>
          </div>
        </div>
        <nav className="app-nav">
          <NavLink to="/client/joiners">Joiners</NavLink>
          <NavLink to="/client/workers">Workers</NavLink>
          <NavLink to="/client/attendance">Attendance &amp; Leave</NavLink>
          <NavLink to="/client/exports">Exports</NavLink>
          <NavLink to="/client/settings">Settings</NavLink>
        </nav>
      </header>
      <main className="page-main">{children}</main>
    </div>
  );
}

export function RecruiterLayout({
  me,
  children,
}: {
  me: MeResponse;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const handleLogout = async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    navigate('/login');
  };

  return (
    <div className="rec-shell">
      <header className="rec-header">
        <div>
          <div style={{ fontWeight: 800, fontSize: 18 }}>Saathi · Recruiter</div>
          <div style={{ fontSize: 12.5, opacity: 0.85 }}>{me.user.name}</div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          style={{
            background: 'rgba(255,255,255,0.16)',
            border: 0,
            color: '#fff',
            borderRadius: 8,
            padding: '8px 12px',
            fontWeight: 600,
          }}
        >
          Sign out
        </button>
      </header>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>{children}</div>
      <nav className="rec-nav">
        <NavLink to="/r/add">＋ Add worker</NavLink>
        <NavLink to="/r/recruits">My recruits</NavLink>
      </nav>
    </div>
  );
}
