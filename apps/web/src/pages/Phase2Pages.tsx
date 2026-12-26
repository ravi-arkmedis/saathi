import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

interface AttendanceResp {
  summary: { total: number; present: number; halfDay: number; leave: number; absent: number };
  items: Array<{
    id: string;
    recordId: string;
    employeeCode: string;
    workerName: string;
    clientName: string;
    workDate: string;
    shift: string;
    status: string;
    source: string;
    checkInAt: string | null;
    checkOutAt: string | null;
  }>;
}

interface LeavesResp {
  items: Array<{
    id: string;
    employeeCode: string;
    workerName: string;
    clientName: string;
    fromDate: string;
    toDate: string;
    leaveType: string;
    reason: string;
    status: string;
    decisionNote: string | null;
  }>;
}

interface GrievancesResp {
  items: Array<{
    id: string;
    ticketNumber: string;
    clientName: string;
    category: string;
    isPosh: boolean;
    anonymous: boolean;
    workerName: string;
    mobileMasked: string;
    description: string;
    status: string;
    resolutionNote: string | null;
    slaBreached: boolean;
    createdAt: string;
  }>;
}

interface CheckInsResp {
  items: Array<{
    id: string;
    employeeCode: string;
    workerName: string;
    clientName: string;
    milestone: string;
    status: string;
    rating: number | null;
    safetyScore: number | null;
    sentAt: string;
    completedAt: string | null;
  }>;
}

export function AttendanceLeavePage() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));

  const attQuery = useQuery({
    queryKey: ['phase2-attendance', month],
    queryFn: () => apiFetch<AttendanceResp>(`/api/v1/phase2/attendance?month=${month}`),
  });

  const leaveQuery = useQuery({
    queryKey: ['phase2-leaves'],
    queryFn: () => apiFetch<LeavesResp>('/api/v1/phase2/leaves'),
  });

  const decideLeave = useMutation({
    mutationFn: (p: { id: string; decision: 'approved' | 'rejected'; note?: string }) =>
      apiFetch(`/api/v1/phase2/leaves/${p.id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision: p.decision, note: p.note }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['phase2-leaves'] });
      void qc.invalidateQueries({ queryKey: ['phase2-attendance'] });
    },
  });

  const s = attQuery.data?.summary ?? { total: 0, present: 0, halfDay: 0, leave: 0, absent: 0 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 className="page-title">Attendance &amp; Leave</h1>
          <p className="page-sub">Daily WhatsApp check-ins, shift records, and worker leave approvals.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} />
          <a href={`/api/v1/phase2/attendance/export.xlsx?month=${month}`} className="btn btn-primary" style={{ textDecoration: 'none' }}>
            Download Excel
          </a>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi"><div className="kpi-label">Logged entries</div><div className="kpi-val">{s.total}</div></div>
        <div className="kpi"><div className="kpi-label">Present</div><div className="kpi-val" style={{ color: 'var(--ok)' }}>{s.present}</div></div>
        <div className="kpi"><div className="kpi-label">Half day</div><div className="kpi-val">{s.halfDay}</div></div>
        <div className="kpi"><div className="kpi-label">On leave</div><div className="kpi-val" style={{ color: 'var(--warn)' }}>{s.leave}</div></div>
        <div className="kpi"><div className="kpi-label">Absent</div><div className="kpi-val" style={{ color: 'var(--bad)' }}>{s.absent}</div></div>
      </div>

      <div className="card">
        <h2 className="section-title">Pending &amp; Recent Leave Requests</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Worker</th>
              <th>Client</th>
              <th>Dates</th>
              <th>Type &amp; Reason</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {(leaveQuery.data?.items ?? []).map((lv) => (
              <tr key={lv.id}>
                <td><b>{lv.workerName}</b><div style={{ fontSize: 12, color: 'var(--muted)' }}>{lv.employeeCode}</div></td>
                <td>{lv.clientName}</td>
                <td>{lv.fromDate}{lv.toDate !== lv.fromDate ? ` → ${lv.toDate}` : ''}</td>
                <td><b>{lv.leaveType}</b> · {lv.reason}</td>
                <td>
                  <StatusChip tone={lv.status === 'approved' ? 'ok' : lv.status === 'rejected' ? 'bad' : 'warn'}>
                    {lv.status}
                  </StatusChip>
                </td>
                <td>
                  {lv.status === 'pending' ? (
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => decideLeave.mutate({ id: lv.id, decision: 'approved', note: 'Approved' })}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => decideLeave.mutate({ id: lv.id, decision: 'rejected', note: 'Shift coverage needed' })}
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>{lv.decisionNote ?? '—'}</span>
                  )}
                </td>
              </tr>
            ))}
            {(leaveQuery.data?.items ?? []).length === 0 && (
              <tr><td colSpan={6} style={{ color: 'var(--muted)', textAlign: 'center', padding: 20 }}>No leave requests yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2 className="section-title">Daily Attendance Log ({month})</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Code</th>
              <th>Worker</th>
              <th>Client</th>
              <th>Shift</th>
              <th>Status</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {(attQuery.data?.items ?? []).map((a) => (
              <tr key={a.id}>
                <td>{a.workDate}</td>
                <td><code>{a.employeeCode}</code></td>
                <td>{a.workerName}</td>
                <td>{a.clientName}</td>
                <td>{a.shift}</td>
                <td>
                  <StatusChip tone={a.status === 'present' ? 'ok' : a.status === 'leave' ? 'warn' : 'bad'}>
                    {a.status}
                  </StatusChip>
                </td>
                <td>{a.source}</td>
              </tr>
            ))}
            {(attQuery.data?.items ?? []).length === 0 && (
              <tr><td colSpan={7} style={{ color: 'var(--muted)', textAlign: 'center', padding: 20 }}>No attendance records for {month}.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function GrievancesPoshPage() {
  const qc = useQueryClient();
  const [notes, setNotes] = useState<Record<string, string>>({});

  const q = useQuery({
    queryKey: ['phase2-grievances'],
    queryFn: () => apiFetch<GrievancesResp>('/api/v1/phase2/grievances'),
  });

  const checkinsQ = useQuery({
    queryKey: ['phase2-checkins'],
    queryFn: () => apiFetch<CheckInsResp>('/api/v1/phase2/checkins'),
  });

  const updateGrv = useMutation({
    mutationFn: (p: { id: string; status: 'investigating' | 'resolved' | 'closed'; resolutionNote: string }) =>
      apiFetch(`/api/v1/phase2/grievances/${p.id}/update`, {
        method: 'POST',
        body: JSON.stringify({ status: p.status, resolutionNote: p.resolutionNote }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['phase2-grievances'] }),
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 className="page-title">Grievances, POSH &amp; Worker Check-ins</h1>
        <p className="page-sub">Confidential HR / POSH Internal Committee queue (24h POSH SLA · 48h general SLA) and Day 1/7/30 safety check-ins.</p>
      </div>

      <div className="card">
        <h2 className="section-title">Confidential Grievances &amp; POSH Cases</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {(q.data?.items ?? []).map((g) => (
            <div key={g.id} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14, background: g.isPosh ? '#fff7f5' : '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <b>{g.ticketNumber}</b> · {g.clientName} · {g.workerName} ({g.mobileMasked})
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {g.isPosh && <StatusChip tone="bad">POSH · 24h SLA</StatusChip>}
                  {g.anonymous && <StatusChip tone="mute">Anonymous</StatusChip>}
                  <StatusChip tone={g.status === 'resolved' || g.status === 'closed' ? 'ok' : g.slaBreached ? 'bad' : 'warn'}>
                    {g.status}
                  </StatusChip>
                </div>
              </div>
              <p style={{ margin: '8px 0', color: 'var(--ink)' }}>{g.description}</p>
              {g.status !== 'resolved' && g.status !== 'closed' ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  <input
                    className="input"
                    placeholder="Resolution / investigation note…"
                    value={notes[g.id] ?? ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [g.id]: e.target.value }))}
                    style={{ flex: 1, minWidth: 220 }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={(notes[g.id] ?? '').trim().length < 2}
                    onClick={() => updateGrv.mutate({ id: g.id, status: 'resolved', resolutionNote: notes[g.id]!.trim() })}
                  >
                    Resolve &amp; Notify Worker
                  </button>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--ok)' }}>Resolution: {g.resolutionNote}</div>
              )}
            </div>
          ))}
          {(q.data?.items ?? []).length === 0 && (
            <div style={{ color: 'var(--muted)', padding: 12 }}>No open grievances or POSH cases.</div>
          )}
        </div>
      </div>

      <div className="card">
        <h2 className="section-title">Day 1 / Day 7 / Day 30 Check-ins &amp; Safety Quiz</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Worker</th>
              <th>Client</th>
              <th>Milestone</th>
              <th>Status</th>
              <th>Rating / Safety Score</th>
            </tr>
          </thead>
          <tbody>
            {(checkinsQ.data?.items ?? []).map((c) => (
              <tr key={c.id}>
                <td><code>{c.employeeCode}</code></td>
                <td>{c.workerName}</td>
                <td>{c.clientName}</td>
                <td>{c.milestone}</td>
                <td><StatusChip tone={c.status === 'completed' ? 'ok' : 'warn'}>{c.status}</StatusChip></td>
                <td>
                  {c.milestone === 'safety_quiz'
                    ? (c.safetyScore !== null ? `${c.safetyScore}/100` : 'Pending')
                    : (c.rating !== null ? `${c.rating}/5` : 'Pending')}
                </td>
              </tr>
            ))}
            {(checkinsQ.data?.items ?? []).length === 0 && (
              <tr><td colSpan={6} style={{ color: 'var(--muted)', textAlign: 'center', padding: 16 }}>No check-in surveys dispatched yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
