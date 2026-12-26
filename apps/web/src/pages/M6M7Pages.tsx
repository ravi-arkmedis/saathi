import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

// ---------------------------------------------------------------------------
// S29 · Onboarding Dashboard (/dashboard)
// ---------------------------------------------------------------------------
export function DashboardPage() {
  const [month, setMonth] = useState('');

  const dash = useQuery({
    queryKey: ['dashboard', month],
    queryFn: () =>
      apiFetch<{
        kpis: {
          started: number;
          confirmed: number;
          pending: number;
          notReplying: number;
          avgHoursToConfirm: number;
        };
        funnel: Array<{ key: string; label: string; count: number }>;
        byClient: Array<{
          clientId: string;
          codePrefix: string;
          clientName: string;
          started: number;
          confirmed: number;
          pending: number;
          notReplying: number;
        }>;
        closingAtMonthEnd: Array<{
          recordId: string;
          workerName: string;
          clientName: string;
          codePrefix: string;
          currentStep: string;
          silentDays: number;
          monthEndDay: number;
        }>;
      }>(`/api/v1/dashboard${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  });

  const maxFunnel = Math.max(1, ...(dash.data?.funnel.map((f) => f.count) ?? [1]));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Onboarding dashboard</h1>
          <p>Live funnel, by-client progress and silent records closing at month end.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="month"
            className="input"
            style={{ width: 170 }}
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
          <a className="btn" href={`/api/v1/exports/records.csv${month ? `?month=${month}` : ''}`}>
            Export CSV
          </a>
          <a className="btn primary" href={`/api/v1/exports/client-month.xlsx${month ? `?month=${month}` : ''}`}>
            Export Excel (.xlsx)
          </a>
        </div>
      </div>

      {/* KPI Tiles */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <div className="card">
          <div style={{ fontSize: 30, fontWeight: 800 }}>{dash.data?.kpis.started ?? 0}</div>
          <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Started</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--ok)' }}>{dash.data?.kpis.confirmed ?? 0}</div>
          <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Confirmed</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--warn)' }}>{dash.data?.kpis.pending ?? 0}</div>
          <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Pending</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--bad)' }}>{dash.data?.kpis.notReplying ?? 0}</div>
          <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Not replying (72h+)</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 30, fontWeight: 800 }}>{dash.data?.kpis.avgHoursToConfirm ?? 0}h</div>
          <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Avg time to confirm</div>
        </div>
      </div>

      <div className="grid-2">
        {/* Funnel Bars */}
        <section className="card">
          <h2>Onboarding funnel</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {dash.data?.funnel.map((stage) => (
              <div key={stage.key}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, marginBottom: 4 }}>
                  <span>{stage.label}</span>
                  <b>{stage.count}</b>
                </div>
                <div style={{ height: 10, background: 'var(--line-2)', borderRadius: 99, overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.round((stage.count / maxFunnel) * 100)}%`,
                      height: '100%',
                      background: stage.key === 'confirmed' ? '#0e7a4f' : '#075e54',
                      borderRadius: 99,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* By-client breakdown */}
        <section className="card">
          <h2>By client</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Started</th>
                  <th>Confirmed</th>
                  <th>Pending</th>
                  <th>Silent</th>
                </tr>
              </thead>
              <tbody>
                {dash.data?.byClient.map((c) => (
                  <tr key={c.clientId}>
                    <td>
                      <b>{c.clientName}</b> <span style={{ color: 'var(--muted)' }}>({c.codePrefix})</span>
                    </td>
                    <td>{c.started}</td>
                    <td><StatusChip tone="ok">{c.confirmed}</StatusChip></td>
                    <td>{c.pending}</td>
                    <td>{c.notReplying > 0 ? <StatusChip tone="bad">{c.notReplying}</StatusChip> : '0'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Not Replying Closing at Month End */}
      <section className="card">
        <h2>Not replying · will close at month end</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Worker</th>
                <th>Client</th>
                <th>Stuck at</th>
                <th>Silent days</th>
                <th>Closes on</th>
              </tr>
            </thead>
            <tbody>
              {dash.data?.closingAtMonthEnd.map((r) => (
                <tr key={r.recordId}>
                  <td>
                    <Link to={`/records/${r.recordId}`} style={{ fontWeight: 700 }}>{r.workerName}</Link>
                  </td>
                  <td>{r.codePrefix} · {r.clientName}</td>
                  <td>{r.currentStep}</td>
                  <td><StatusChip tone="bad">{r.silentDays} days</StatusChip></td>
                  <td>{r.monthEndDay}th · 23:59 IST</td>
                </tr>
              ))}
              {dash.data?.closingAtMonthEnd.length === 0 && (
                <tr><td colSpan={5} style={{ color: 'var(--muted)' }}>No silent records flagged.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// S33 · Change Requests (/change-requests)
// ---------------------------------------------------------------------------
export function ChangeRequestsPage() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [msg, setMsg] = useState('');

  const crs = useQuery({
    queryKey: ['change-requests'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          number: string;
          employeeCode: string | null;
          workerName: string;
          clientName: string;
          fieldGroup: string;
          status: string;
          oldValue: Record<string, unknown>;
          newValue: Record<string, unknown>;
          rejectReason: string | null;
          resultingVersion: number | null;
          createdAt: string;
        }>;
      }>('/api/v1/change-requests'),
  });

  const active = crs.data?.items.find((c) => c.id === selectedId) ?? crs.data?.items[0];

  const approve = async (step: 1 | 2) => {
    if (!active) return;
    setMsg('');
    try {
      const res = await apiFetch<{ status: string; resultingVersion: number | null }>(
        `/api/v1/change-requests/${active.id}/approve`,
        { method: 'POST', body: JSON.stringify({ step }) },
      );
      setMsg(`Approved step ${step} -> ${res.status}${res.resultingVersion ? ` (version ${res.resultingVersion})` : ''}`);
      await qc.invalidateQueries({ queryKey: ['change-requests'] });
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  const reject = async (step: 1 | 2) => {
    if (!active || !rejectReason.trim()) return;
    await apiFetch(`/api/v1/change-requests/${active.id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ step, reason: rejectReason }),
    });
    setRejectReason('');
    setMsg(`Rejected ${active.number} and notified worker.`);
    await qc.invalidateQueries({ queryKey: ['change-requests'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Change requests</h1>
          <p>Step-1 approver then Payroll approval. Approved changes write version N+1 and keep history read-only.</p>
        </div>
      </div>
      {msg && <div className="chip ok">{msg}</div>}
      <div className="grid-2">
        <section className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Worker</th>
                  <th>Field</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {crs.data?.items.map((cr) => (
                  <tr
                    key={cr.id}
                    className={active?.id === cr.id ? 'selected' : ''}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedId(cr.id)}
                  >
                    <td><b>{cr.number}</b></td>
                    <td>{cr.workerName}<div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{cr.employeeCode ?? cr.clientName}</div></td>
                    <td>{cr.fieldGroup}</td>
                    <td>
                      <StatusChip tone={cr.status === 'approved' ? 'ok' : cr.status === 'rejected' ? 'bad' : 'warn'}>
                        {cr.status}
                      </StatusChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          {active ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2>{active.number} · {active.workerName} ({active.fieldGroup})</h2>
              <div className="grid-2" style={{ gap: 10 }}>
                <div style={{ background: '#f6f8f7', padding: 12, borderRadius: 12 }}>
                  <b>Current value</b>
                  <pre style={{ fontSize: 12.5, margin: '6px 0 0', overflowX: 'auto' }}>{JSON.stringify(active.oldValue, null, 2)}</pre>
                </div>
                <div style={{ background: '#e3f5ec', padding: 12, borderRadius: 12 }}>
                  <b>Requested new value</b>
                  <pre style={{ fontSize: 12.5, margin: '6px 0 0', overflowX: 'auto' }}>{JSON.stringify(active.newValue, null, 2)}</pre>
                </div>
              </div>

              {(active.status === 'pending_1' || active.status === 'pending_2') && (
                <>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => approve(active.status === 'pending_1' ? 1 : 2)}
                    >
                      ✓ Approve ({active.status === 'pending_1' ? 'Step 1' : 'Step 2 · Create new version'})
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input"
                      placeholder="Rejection reason (shown to worker)…"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn danger"
                      disabled={rejectReason.trim().length < 2}
                      onClick={() => reject(active.status === 'pending_1' ? 1 : 2)}
                    >
                      Reject
                    </button>
                  </div>
                </>
              )}
              {active.rejectReason && <div className="chip bad">Rejected: {active.rejectReason}</div>}
              {active.resultingVersion && <div className="chip ok">Published as version {active.resultingVersion}</div>}
            </div>
          ) : (
            <div style={{ color: 'var(--muted)' }}>No change requests.</div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// US-901 · HR Queries (/queries)
// ---------------------------------------------------------------------------
export function QueriesPage() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [replyText, setReplyText] = useState('');

  const queries = useQuery({
    queryKey: ['queries'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          workerName: string;
          mobileMasked: string;
          topic: string;
          status: string;
          waitingHours: number;
          slaBreached: boolean;
          messages: Array<{ by: string; text: string; at: string }>;
        }>;
      }>('/api/v1/queries?status=all'),
  });

  const active = queries.data?.items.find((q) => q.id === selectedId) ?? queries.data?.items[0];

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !replyText.trim()) return;
    await apiFetch(`/api/v1/queries/${active.id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ text: replyText }),
    });
    setReplyText('');
    await qc.invalidateQueries({ queryKey: ['queries'] });
  };

  const closeQuery = async () => {
    if (!active) return;
    await apiFetch(`/api/v1/queries/${active.id}/close`, { method: 'POST' });
    await qc.invalidateQueries({ queryKey: ['queries'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Worker queries</h1>
          <p>Questions from WhatsApp ("OM से बात करें" &amp; payslip help). SLA: first reply within 1 working day.</p>
        </div>
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Topic</th>
                  <th>Waiting</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {queries.data?.items.map((q) => (
                  <tr
                    key={q.id}
                    className={active?.id === q.id ? 'selected' : ''}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedId(q.id)}
                  >
                    <td><b>{q.workerName}</b><div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{q.mobileMasked}</div></td>
                    <td>{q.topic}</td>
                    <td><StatusChip tone={q.slaBreached ? 'bad' : 'mute'}>{q.waitingHours}h</StatusChip></td>
                    <td><StatusChip tone={q.status === 'closed' ? 'mute' : q.status === 'answered' ? 'ok' : 'warn'}>{q.status}</StatusChip></td>
                  </tr>
                ))}
                {queries.data?.items.length === 0 && (
                  <tr><td colSpan={4} style={{ color: 'var(--muted)' }}>No worker queries yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          {active ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ margin: 0 }}>{active.workerName} · {active.topic}</h2>
                {active.status !== 'closed' && (
                  <button type="button" className="btn" onClick={closeQuery}>Close query</button>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {active.messages.map((m, i) => (
                  <div
                    key={i}
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      background: m.by === 'hr' ? '#e3f5ec' : '#f6f8f7',
                      alignSelf: m.by === 'hr' ? 'flex-end' : 'flex-start',
                      maxWidth: '88%',
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 700 }}>{m.by === 'hr' ? 'OM HR' : 'Worker'}</div>
                    <div>{m.text}</div>
                  </div>
                ))}
              </div>
              {active.status !== 'closed' && (
                <form onSubmit={sendReply} style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input"
                    placeholder="Reply to worker on WhatsApp…"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                  />
                  <button type="submit" className="btn primary">Send</button>
                </form>
              )}
            </div>
          ) : (
            <div style={{ color: 'var(--muted)' }}>Select a query to view thread and reply.</div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// S31 · Payslips Upload & Matching (/payslips)
// ---------------------------------------------------------------------------
export function PayslipsPage() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [clientId, setClientId] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const clients = useQuery({
    queryKey: ['clients-for-payslips'],
    queryFn: () => apiFetch<{ items: Array<{ id: string; name: string; codePrefix: string }> }>('/api/v1/clients'),
  });

  const payslips = useQuery({
    queryKey: ['payslips', month],
    queryFn: () =>
      apiFetch<{
        byClient: Array<{
          clientId: string;
          codePrefix: string;
          clientName: string;
          payslipDay: number;
          uploaded: number;
          matched: number;
          unmatched: number;
          sent: number;
        }>;
        unmatched: Array<{
          id: string;
          clientName: string;
          parsedCode: string | null;
          suggestedCode: string | null;
          suggestedRecordId: string | null;
          reason: string | null;
        }>;
      }>(`/api/v1/payslips?month=${encodeURIComponent(month)}`),
  });

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const targetClient = clientId || clients.data?.items[0]?.id;
    if (!targetClient) return;
    const files: Array<{ filename: string; contentBase64: string }> = [];
    for (const f of Array.from(fileList)) {
      const buf = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]!);
      files.push({ filename: f.name, contentBase64: btoa(bin) });
    }
    const res = await apiFetch<{ matchedCount: number; unmatchedCount: number }>('/api/v1/payslips/upload', {
      method: 'POST',
      body: JSON.stringify({ clientId: targetClient, month, files }),
    });
    setStatusMsg(`Uploaded: ${res.matchedCount} matched, ${res.unmatchedCount} unmatched.`);
    await qc.invalidateQueries({ queryKey: ['payslips'] });
  };

  const acceptSuggestion = async (payslipId: string, recordId: string) => {
    await apiFetch(`/api/v1/payslips/${payslipId}/assign`, {
      method: 'POST',
      body: JSON.stringify({ recordId }),
    });
    await qc.invalidateQueries({ queryKey: ['payslips'] });
  };

  const removeUnmatched = async (payslipId: string) => {
    await apiFetch(`/api/v1/payslips/${payslipId}`, { method: 'DELETE' });
    await qc.invalidateQueries({ queryKey: ['payslips'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Payslips</h1>
          <p>Matched strictly by employee code. Unmatched payslips are never sent.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <select
            className="select"
            style={{ width: 220 }}
            value={clientId || clients.data?.items[0]?.id || ''}
            onChange={(e) => setClientId(e.target.value)}
          >
            {clients.data?.items.map((c) => (
              <option key={c.id} value={c.id}>{c.codePrefix} · {c.name}</option>
            ))}
          </select>
          <input type="month" className="input" style={{ width: 160 }} value={month} onChange={(e) => setMonth(e.target.value)} />
          <label className="btn primary" style={{ cursor: 'pointer' }}>
            Upload PDFs
            <input type="file" accept="application/pdf" multiple hidden onChange={(e) => handleUploadFiles(e.target.files)} />
          </label>
        </div>
      </div>

      {statusMsg && <div className="chip ok">{statusMsg}</div>}

      <section className="card">
        <h2>Per-client status ({month})</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Client</th>
                <th>Payslip day</th>
                <th>Uploaded</th>
                <th>Matched</th>
                <th>Unmatched</th>
                <th>Sent on WhatsApp</th>
              </tr>
            </thead>
            <tbody>
              {payslips.data?.byClient.map((c) => (
                <tr key={c.clientId}>
                  <td><b>{c.clientName}</b> ({c.codePrefix})</td>
                  <td>{c.payslipDay}th · 09:00 IST</td>
                  <td>{c.uploaded}</td>
                  <td><StatusChip tone="ok">{c.matched}</StatusChip></td>
                  <td>{c.unmatched > 0 ? <StatusChip tone="bad">{c.unmatched}</StatusChip> : '0'}</td>
                  <td>{c.sent}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {payslips.data && payslips.data.unmatched.length > 0 && (
        <section className="card">
          <h2>Unmatched payslips (blocked from sending)</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Parsed code</th>
                  <th>Problem</th>
                  <th>Fix</th>
                </tr>
              </thead>
              <tbody>
                {payslips.data.unmatched.map((u) => (
                  <tr key={u.id}>
                    <td>{u.clientName}</td>
                    <td><code>{u.parsedCode ?? 'None'}</code></td>
                    <td>{u.reason}</td>
                    <td style={{ display: 'flex', gap: 8 }}>
                      {u.suggestedCode && u.suggestedRecordId && (
                        <button type="button" className="btn primary" onClick={() => acceptSuggestion(u.id, u.suggestedRecordId!)}>
                          Use {u.suggestedCode}
                        </button>
                      )}
                      <button type="button" className="btn danger" onClick={() => removeUnmatched(u.id)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// US-707 / Section 5 · Platform Admin Area (/platform)
// ---------------------------------------------------------------------------
export function PlatformPage() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');

  const agencies = useQuery({
    queryKey: ['platform-agencies'],
    queryFn: () =>
      apiFetch<{ items: Array<{ id: string; name: string; legalName: string; companyCount: number; clientCount: number; whatsappNumberCount: number }> }>(
        '/api/v1/platform/agencies',
      ),
  });

  const health = useQuery({
    queryKey: ['platform-health'],
    queryFn: () => apiFetch<{ ok: boolean; agencyCount: number; recentIntegrationCalls: unknown[] }>('/api/v1/platform/health'),
  });

  const createAgency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await apiFetch('/api/v1/platform/agencies', {
      method: 'POST',
      body: JSON.stringify({ name, legalName: legalName || name, consentEntityName: name }),
    });
    setName('');
    setLegalName('');
    await qc.invalidateQueries({ queryKey: ['platform-agencies'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Saathi Platform Admin</h1>
          <p>Multi-agency provisioning and integration health. Worker personal data is strictly inaccessible here.</p>
        </div>
        <StatusChip tone={health.data?.ok ? 'ok' : 'warn'}>
          System {health.data?.ok ? 'Healthy' : 'Checking'}
        </StatusChip>
      </div>

      <div className="grid-2">
        <section className="card">
          <h2>Agencies ({agencies.data?.items.length ?? 0})</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Agency</th>
                  <th>Companies</th>
                  <th>Clients</th>
                  <th>WA Numbers</th>
                </tr>
              </thead>
              <tbody>
                {agencies.data?.items.map((a) => (
                  <tr key={a.id}>
                    <td><b>{a.name}</b><div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{a.legalName}</div></td>
                    <td>{a.companyCount}</td>
                    <td>{a.clientCount}</td>
                    <td>{a.whatsappNumberCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <h2>Add Agency (Config-only)</h2>
          <form onSubmit={createAgency} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label className="field">
              Agency name
              <input className="input" placeholder="Apex Staffing Solutions" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field">
              Legal entity name
              <input className="input" placeholder="Apex Staffing Solutions Pvt. Ltd." value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </label>
            <button type="submit" className="btn primary">Create Agency</button>
          </form>
        </section>
      </div>
    </>
  );
}
