import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

// ---------------------------------------------------------------------------
// S16 · Review Cases Queue (/review)
// ---------------------------------------------------------------------------
export function ReviewPage() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string>('');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');

  const cases = useQuery({
    queryKey: ['review-cases'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          recordId: string;
          type: string;
          workerName: string;
          clientName: string;
          codePrefix: string;
          waitingMinutes: number;
          slaBreached: boolean;
          payload?: Record<string, unknown>;
          bankSummary: {
            bankName: string;
            ifsc: string;
            last4: string;
            holderNameTyped: string;
            holderNameBank: string | null;
            matchScore: number | null;
          } | null;
        }>;
      }>('/api/v1/review-cases?status=open'),
  });

  const active = cases.data?.items.find((c) => c.id === selectedId) ?? cases.data?.items[0];

  const decide = async (decision: 'accept' | 'ask_another' | 'call' | 'reject') => {
    if (!active || !note.trim()) return;
    await apiFetch(`/api/v1/review-cases/${active.id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    });
    setNote('');
    setMsg(`Decision "${decision}" saved and worker notified.`);
    await qc.invalidateQueries({ queryKey: ['review-cases'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Review cases</h1>
          <p>Oldest first. Every decision is logged and immediately messages the worker on WhatsApp.</p>
        </div>
      </div>
      {msg && <div className="chip ok">{msg}</div>}
      <div className="grid-2">
        <section className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Reason</th>
                  <th>Waiting</th>
                </tr>
              </thead>
              <tbody>
                {cases.data?.items.map((c) => (
                  <tr
                    key={c.id}
                    className={active?.id === c.id ? 'selected' : ''}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <td>
                      <b>{c.workerName}</b>
                      <div style={{ fontSize: 13, color: 'var(--muted)' }}>{c.codePrefix} · {c.clientName}</div>
                    </td>
                    <td><StatusChip tone="warn">{c.type.replace(/_/g, ' ')}</StatusChip></td>
                    <td>
                      <StatusChip tone={c.slaBreached ? 'bad' : 'mute'}>
                        {Math.floor(c.waitingMinutes / 60)}h {c.waitingMinutes % 60}m
                      </StatusChip>
                    </td>
                  </tr>
                ))}
                {cases.data?.items.length === 0 && (
                  <tr><td colSpan={3} style={{ color: 'var(--muted)' }}>No open review cases.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          {active ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2>{active.workerName} · {active.type.replace(/_/g, ' ')}</h2>
              {active.type === 'voice_consent' && (
                <div style={{ background: '#f6f8f7', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div><b>Voice consent recording (US-206):</b></div>
                  <audio controls src={`/api/v1/review-cases/${active.id}/media/0`} style={{ width: '100%' }} />
                  {typeof active.payload?.scriptText === 'string' && (
                    <div style={{ fontSize: 13.5, color: 'var(--ink)' }}>
                      <b>Script:</b> “{active.payload.scriptText}”
                    </div>
                  )}
                </div>
              )}
              {active.bankSummary && (
                <div style={{ background: '#f6f8f7', borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div><b>Bank:</b> {active.bankSummary.bankName} ({active.bankSummary.ifsc}) ••••{active.bankSummary.last4}</div>
                  <div><b>Typed name:</b> {active.bankSummary.holderNameTyped}</div>
                  <div><b>Bank holder name:</b> {active.bankSummary.holderNameBank ?? '—'}</div>
                  <div><b>Match score:</b> <StatusChip tone="warn">{active.bankSummary.matchScore ?? 0} / 100</StatusChip></div>
                </div>
              )}
              <label className="field">
                Decision note (required, audited)
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder="Verified same person via surname spelling / verified voice consent…"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button type="button" className="btn primary" disabled={note.trim().length < 2} onClick={() => decide('accept')}>
                  {active.type === 'voice_consent' ? '✓ Accept voice consent' : '✓ Accept: same person'}
                </button>
                {active.type === 'voice_consent' ? (
                  <button type="button" className="btn" disabled={note.trim().length < 2} onClick={() => decide('reject')}>
                    ✕ Reject recording
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn" disabled={note.trim().length < 2} onClick={() => decide('ask_another')}>
                      Ask for another account
                    </button>
                    <button type="button" className="btn" disabled={note.trim().length < 2} onClick={() => decide('call')}>
                      Call worker
                    </button>
                  </>
                )}
              </div>
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>Every decision is logged in the audit trail.</div>
            </div>
          ) : (
            <div style={{ color: 'var(--muted)' }}>Select a review case from the queue.</div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// S20 · Approvals Queue (/approvals)
// ---------------------------------------------------------------------------
export function ApprovalsPage() {
  const qc = useQueryClient();
  const [mineOnly, setMineOnly] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sbField, setSbField] = useState('nominee');
  const [sbNote, setSbNote] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const approvals = useQuery({
    queryKey: ['approvals', mineOnly],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          workerName: string;
          clientName: string;
          codePrefix: string;
          status: string;
          readySince: string;
          step1ApproverName: string;
          step2ApproverName: string;
          step1ApprovedAt: string | null;
          waitingForMe: boolean;
          checklist: {
            aadhaarVerified: boolean;
            aadhaarLast4: string | null;
            panMasked: string | null;
            bank: { bankName: string; branch: string; last4: string; matchScore: number | null } | null;
            formsAccepted: number;
            totalForms: number;
          };
        }>;
      }>(`/api/v1/approvals?mine=${mineOnly ? 'true' : 'false'}`),
  });

  const active = approvals.data?.items.find((i) => i.id === selectedId) ?? approvals.data?.items[0];

  const handleApprove = async () => {
    if (!active) return;
    const step = active.status === 'awaiting_approval_1' ? 1 : 2;
    try {
      await apiFetch(`/api/v1/records/${active.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ step }),
      });
      setStatusMsg(`Approved step ${step} for ${active.workerName}.`);
      await qc.invalidateQueries({ queryKey: ['approvals'] });
    } catch (err) {
      setStatusMsg((err as Error).message);
    }
  };

  const handleSendBack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active) return;
    const step = active.status === 'awaiting_approval_1' ? 1 : 2;
    await apiFetch(`/api/v1/records/${active.id}/send-back`, {
      method: 'POST',
      body: JSON.stringify({ step, field: sbField, note: sbNote }),
    });
    setSendBackOpen(false);
    setSbNote('');
    setStatusMsg(`Sent back ${active.workerName} for "${sbField}".`);
    await qc.invalidateQueries({ queryKey: ['approvals'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p>Every record is approved at Step 1, then Step 2 (by two different approvers), before the worker sees his summary.</p>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
          Waiting for me only
        </label>
      </div>

      {statusMsg && <div className="chip ok">{statusMsg}</div>}

      <div className="grid-2">
        <section className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Worker</th>
                  <th>Step 1</th>
                  <th>Step 2</th>
                </tr>
              </thead>
              <tbody>
                {approvals.data?.items.map((item) => (
                  <tr
                    key={item.id}
                    className={active?.id === item.id ? 'selected' : ''}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedId(item.id)}
                  >
                    <td>
                      <b>{item.workerName}</b>
                      <div style={{ fontSize: 13, color: 'var(--muted)' }}>{item.codePrefix} · {item.clientName}</div>
                    </td>
                    <td>
                      <StatusChip tone={item.status === 'awaiting_approval_2' ? 'ok' : item.status === 'sent_back' ? 'bad' : 'warn'}>
                        {item.status === 'awaiting_approval_2' ? `${item.step1ApproverName} ✓` : item.status === 'sent_back' ? 'Sent back' : 'Waiting'}
                      </StatusChip>
                    </td>
                    <td>
                      <StatusChip tone={item.status === 'awaiting_approval_2' ? 'warn' : 'mute'}>
                        {item.status === 'awaiting_approval_2' ? `${item.step2ApproverName} · waiting` : '—'}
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
              <h2>{active.workerName} · {active.clientName}</h2>
              <div className="grid-2" style={{ gap: 10 }}>
                <div style={{ border: '1px solid #b9e2cc', background: active.status === 'awaiting_approval_2' ? '#e3f5ec' : '#fff', borderRadius: 12, padding: 12 }}>
                  <b>Step 1 · {active.step1ApproverName}</b>
                  <div style={{ fontSize: 13 }}>{active.status === 'awaiting_approval_2' ? 'Approved ✓' : 'Waiting'}</div>
                </div>
                <div style={{ border: active.status === 'awaiting_approval_2' ? '2px solid #075e54' : '1px solid var(--line)', borderRadius: 12, padding: 12 }}>
                  <b>Step 2 · {active.step2ApproverName}</b>
                  <div style={{ fontSize: 13 }}>{active.status === 'awaiting_approval_2' ? 'Waiting' : 'Pending step 1'}</div>
                </div>
              </div>

              <div>
                <div style={{ padding: '8px 0', borderTop: '1px solid var(--line-2)' }}>
                  ✓ <b>Aadhaar QR:</b> {active.checklist.aadhaarVerified ? `Verified (XXXX XXXX ${active.checklist.aadhaarLast4 ?? ''})` : 'Pending'}
                </div>
                <div style={{ padding: '8px 0', borderTop: '1px solid var(--line-2)' }}>
                  ✓ <b>PAN:</b> {active.checklist.panMasked ?? '—'}
                </div>
                <div style={{ padding: '8px 0', borderTop: '1px solid var(--line-2)' }}>
                  ✓ <b>Bank:</b> {active.checklist.bank ? `${active.checklist.bank.bankName} ••••${active.checklist.bank.last4} (score ${active.checklist.bank.matchScore ?? '—'})` : '—'}
                </div>
                <div style={{ padding: '8px 0', borderTop: '1px solid var(--line-2)' }}>
                  ✓ <b>Forms:</b> {active.checklist.formsAccepted} / {active.checklist.totalForms} accepted
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button type="button" className="btn primary" disabled={!active.waitingForMe} onClick={handleApprove}>
                  ✓ Approve
                </button>
                <button type="button" className="btn" disabled={!active.waitingForMe} onClick={() => setSendBackOpen(!sendBackOpen)}>
                  Send back with one correction
                </button>
                <Link to={`/records/${active.id}`} className="btn">View full record</Link>
              </div>

              {sendBackOpen && (
                <form onSubmit={handleSendBack} style={{ background: '#f6f8f7', padding: 14, borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label className="field">
                    Field to fix
                    <select className="select" value={sbField} onChange={(e) => setSbField(e.target.value)}>
                      <option value="nominee">Nominee</option>
                      <option value="father_name">Father's name</option>
                      <option value="bank">Bank account</option>
                      <option value="pan">PAN card</option>
                    </select>
                  </label>
                  <label className="field">
                    Note to worker (max 200 chars)
                    <input className="input" maxLength={200} required value={sbNote} onChange={(e) => setSbNote(e.target.value)} />
                  </label>
                  <button type="submit" className="btn danger">Send back to worker</button>
                </form>
              )}
            </div>
          ) : (
            <div style={{ color: 'var(--muted)' }}>No records waiting for approval.</div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Records List & Record Detail Page (US-706 & US-902 Agency Excel Export)
// ---------------------------------------------------------------------------
export function RecordsListPage() {
  const [q, setQ] = useState('');
  const records = useQuery({
    queryKey: ['records', q],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          workerName: string;
          clientName: string;
          codePrefix: string;
          employeeCode: string | null;
          status: string;
          currentStep: string;
          notReplying: boolean;
        }>;
      }>(`/api/v1/records${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Onboarding records</h1>
          <p>All joiners across your agency. Click any record to inspect timeline, versions and documents.</p>
        </div>
        <a className="btn primary" href="/api/v1/exports/client-month.xlsx">
          Download Agency Excel (.xlsx)
        </a>
      </div>

      <section className="card">
        <input
          className="input"
          style={{ maxWidth: 320, marginBottom: 14 }}
          placeholder="Search by worker name, code or client…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Worker</th>
                <th>Client</th>
                <th>Employee code</th>
                <th>Status</th>
                <th>Step</th>
              </tr>
            </thead>
            <tbody>
              {records.data?.items.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/records/${r.id}`} style={{ fontWeight: 700 }}>{r.workerName}</Link>
                    {r.notReplying && <span style={{ marginLeft: 8 }}><StatusChip tone="bad">Not replying</StatusChip></span>}
                  </td>
                  <td>{r.codePrefix} · {r.clientName}</td>
                  <td><code>{r.employeeCode ?? '—'}</code></td>
                  <td>
                    <StatusChip tone={r.status === 'confirmed' ? 'ok' : r.status === 'closed' ? 'mute' : 'warn'}>
                      {r.status}
                    </StatusChip>
                  </td>
                  <td>{r.currentStep}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function RecordDetailPage() {
  const { id } = useParams();
  const detail = useQuery({
    queryKey: ['record', id],
    queryFn: () =>
      apiFetch<{
        id: string;
        employeeCode: string | null;
        status: string;
        version: number;
        mobileMasked: string;
        client: { name: string; codePrefix: string };
        personalVersions: Array<{
          version: number;
          name: string;
          fatherName: string | null;
          dob: string | null;
          aadhaarLast4: string | null;
          panMasked: string | null;
          uan: string | null;
          esicNumber: string | null;
          esicIpNumber: string | null;
        }>;
        bankVersions: Array<{ version: number; bankName: string; ifsc: string; last4: string; matchScore: number | null }>;
        approvals: Array<{ id: string; step: number; decision: string; decidedAt: string; note: string | null }>;
        changeRequests: Array<{ id: string; number: string; fieldGroup: string; status: string }>;
      }>(`/api/v1/records/${id}`),
    enabled: Boolean(id),
  });

  if (!detail.data) return <div className="card">Loading record…</div>;
  const latest = detail.data.personalVersions[0];
  const bank = detail.data.bankVersions[0];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{latest?.name ?? 'Worker Record'} {detail.data.employeeCode ? `· ${detail.data.employeeCode}` : ''}</h1>
          <p>{detail.data.client.codePrefix} · {detail.data.client.name} · v{detail.data.version}</p>
        </div>
        <StatusChip tone={detail.data.status === 'confirmed' ? 'ok' : 'warn'}>{detail.data.status}</StatusChip>
      </div>

      <div className="grid-2">
        <section className="card">
          <h2>Personal &amp; Statutory Details</h2>
          <div><b>Mobile:</b> {detail.data.mobileMasked}</div>
          <div><b>Father:</b> {latest?.fatherName ?? '—'}</div>
          <div><b>DOB:</b> {latest?.dob ?? '—'}</div>
          <div><b>Aadhaar:</b> {latest?.aadhaarLast4 ? `XXXX XXXX ${latest.aadhaarLast4}` : '—'}</div>
          <div><b>PAN:</b> {latest?.panMasked ?? '—'}</div>
          <div><b>ESIC IP (stated):</b> {latest?.esicIpNumber ?? '—'}</div>
          <div><b>UAN:</b> {latest?.uan ?? '—'}</div>
          <div><b>ESIC No.:</b> {latest?.esicNumber ?? '—'}</div>
        </section>

        <section className="card">
          <h2>Bank &amp; Approvals</h2>
          {bank ? (
            <div style={{ marginBottom: 14 }}>
              <b>{bank.bankName}</b> ({bank.ifsc}) · ••••{bank.last4} · match {bank.matchScore ?? '—'}
            </div>
          ) : (
            <div style={{ color: 'var(--muted)', marginBottom: 14 }}>No bank details yet.</div>
          )}
          <h3>Approvals</h3>
          {detail.data.approvals.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>No approval events yet.</div>
          ) : (
            detail.data.approvals.map((a) => (
              <div key={a.id} style={{ padding: '6px 0', borderTop: '1px solid var(--line-2)' }}>
                Step {a.step}: <b>{a.decision}</b> · {new Date(a.decidedAt).toLocaleString('en-IN')} {a.note ? `(${a.note})` : ''}
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}
