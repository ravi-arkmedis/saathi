import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

// ---------------------------------------------------------------------------
// C01 · Joiners in Progress (/client/joiners)
// ---------------------------------------------------------------------------
export function ClientJoinersPage() {
  const joiners = useQuery({
    queryKey: ['client-joiners'],
    queryFn: () =>
      apiFetch<{
        client: { name: string; location: string; agencyName: string };
        counters: { inProgress: number; confirmedThisMonth: number };
        items: Array<{ id: string; name: string; recruiterName: string; stage: string; expectedJoiningDate: string | null }>;
      }>('/api/v1/client/joiners'),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Joiners in progress</h1>
          <p>{joiners.data?.client.name} · via {joiners.data?.client.agencyName}. Personal details appear only after confirmation.</p>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div style={{ fontSize: 32, fontWeight: 800, color: 'var(--warn)' }}>{joiners.data?.counters.inProgress ?? 0}</div>
          <div style={{ color: 'var(--muted)' }}>Joiners in progress</div>
        </div>
        <div className="card">
          <div style={{ fontSize: 32, fontWeight: 800, color: 'var(--ok)' }}>{joiners.data?.counters.confirmedThisMonth ?? 0}</div>
          <div style={{ color: 'var(--muted)' }}>Confirmed this month</div>
        </div>
      </div>

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Recruiter</th>
                <th>Current stage</th>
                <th>Expected joining</th>
              </tr>
            </thead>
            <tbody>
              {joiners.data?.items.map((j) => (
                <tr key={j.id}>
                  <td><b>{j.name}</b></td>
                  <td>{j.recruiterName}</td>
                  <td><StatusChip tone="warn">{j.stage}</StatusChip></td>
                  <td>{j.expectedJoiningDate ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// C02 · Confirmed Workers (/client/workers)
// ---------------------------------------------------------------------------
export function ClientWorkersPage() {
  const [q, setQ] = useState('');
  const workers = useQuery({
    queryKey: ['client-workers', q],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          employeeCode: string;
          name: string;
          joiningDate: string | null;
          position: string | null;
          uan: string | null;
          esicNumber: string | null;
          missingStatutory: boolean;
          confirmedAt: string | null;
        }>;
      }>(`/api/v1/client/workers${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Confirmed workers</h1>
          <p>Click a worker to view confirmed details and enter UAN / ESIC numbers.</p>
        </div>
      </div>
      <section className="card">
        <input
          className="input"
          style={{ maxWidth: 320, marginBottom: 14 }}
          placeholder="Search name or employee code…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Employee code</th>
                <th>Name</th>
                <th>Position</th>
                <th>UAN</th>
                <th>ESIC no.</th>
                <th>Confirmed on</th>
              </tr>
            </thead>
            <tbody>
              {workers.data?.items.map((w) => (
                <tr key={w.id}>
                  <td><code>{w.employeeCode}</code></td>
                  <td><Link to={`/client/workers/${w.id}`} style={{ fontWeight: 700 }}>{w.name}</Link></td>
                  <td>{w.position ?? '—'}</td>
                  <td>{w.uan ?? <StatusChip tone="warn">Blank</StatusChip>}</td>
                  <td>{w.esicNumber ?? <StatusChip tone="warn">Blank</StatusChip>}</td>
                  <td>{w.confirmedAt ? w.confirmedAt.slice(0, 10) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// C03 · Worker Detail + UAN / ESIC Entry (/client/workers/:id)
// ---------------------------------------------------------------------------
export function ClientWorkerDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [uan, setUan] = useState('');
  const [esicNumber, setEsicNumber] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const worker = useQuery({
    queryKey: ['client-worker', id],
    queryFn: () =>
      apiFetch<{
        id: string;
        employeeCode: string;
        name: string;
        fatherName: string | null;
        dob: string | null;
        gender: string | null;
        panMasked: string | null;
        bank: { bankName: string; ifsc: string; last4: string } | null;
        esicIpNumber: string | null;
        uan: string | null;
        esicNumber: string | null;
        confirmedAt: string | null;
      }>(`/api/v1/client/workers/${id}`),
    enabled: Boolean(id),
  });

  useEffect(() => {
    if (!worker.data) return;
    setUan(worker.data.uan ?? '');
    setEsicNumber(worker.data.esicNumber ?? '');
  }, [worker.data]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      await apiFetch(`/api/v1/client/workers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ uan, esicNumber }),
      });
      setMsg('UAN / ESIC saved and audited.');
      await qc.invalidateQueries({ queryKey: ['client-worker', id] });
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  if (!worker.data) return <div className="card">Loading worker…</div>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{worker.data.name} · {worker.data.employeeCode}</h1>
          <p>Confirmed on {worker.data.confirmedAt?.slice(0, 10) ?? '—'}</p>
        </div>
      </div>

      <div className="grid-2">
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2>Verified Worker Details</h2>
          <div><b>Father:</b> {worker.data.fatherName ?? '—'}</div>
          <div><b>DOB:</b> {worker.data.dob ?? '—'}</div>
          <div><b>Gender:</b> {worker.data.gender ?? '—'}</div>
          <div><b>PAN:</b> {worker.data.panMasked ?? '—'}</div>
          <div><b>Bank:</b> {worker.data.bank ? `${worker.data.bank.bankName} (${worker.data.bank.ifsc}) ••••${worker.data.bank.last4}` : '—'}</div>
          <div><b>Existing ESIC IP (stated by worker):</b> {worker.data.esicIpNumber ?? '—'}</div>
        </section>

        <section className="card">
          <h2>Statutory Numbers (UAN &amp; ESIC)</h2>
          {msg && <div className="chip ok" style={{ marginBottom: 10 }}>{msg}</div>}
          {err && <div className="chip bad" style={{ marginBottom: 10 }}>{err}</div>}
          <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label className="field">
              UAN (12 digits)
              <input className="input" maxLength={12} placeholder="101234567890" value={uan} onChange={(e) => setUan(e.target.value.replace(/\D/g, ''))} />
            </label>
            <label className="field">
              ESIC Number (10 digits)
              <input className="input" maxLength={10} placeholder="3109876543" value={esicNumber} onChange={(e) => setEsicNumber(e.target.value.replace(/\D/g, ''))} />
            </label>
            <button type="submit" className="btn primary">Save UAN &amp; ESIC</button>
          </form>
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// C04 · Monthly Excel Exports (/client/exports)
// ---------------------------------------------------------------------------
export function ClientExportsPage() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Monthly Excel exports</h1>
          <p>Download ESIC &amp; bank summary for confirmed workers (masked PAN, bank last 4 only).</p>
        </div>
      </div>
      <section className="card" style={{ maxWidth: 460, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <label className="field">
          Select month
          <input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        <div style={{ display: 'flex', gap: 10 }}>
          <a className="btn primary" href={`/api/v1/client/exports/month.xlsx?month=${encodeURIComponent(month)}`}>
            Download {month} Excel (.xlsx)
          </a>
          <a className="btn" href="/api/v1/client/exports/month.xlsx">
            Download all confirmed
          </a>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// C05 · Notification Emails Settings (/client/settings)
// ---------------------------------------------------------------------------
export function ClientSettingsPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [saved, setSaved] = useState('');

  const settings = useQuery({
    queryKey: ['client-emails'],
    queryFn: () =>
      apiFetch<{ items: Array<{ id: string; email: string; events: string[] }> }>(
        '/api/v1/client/notification-emails',
      ),
  });

  const addEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    const current = settings.data?.items.map((i) => ({ email: i.email, events: i.events })) ?? [];
    await apiFetch('/api/v1/client/notification-emails', {
      method: 'PUT',
      body: JSON.stringify({
        emails: [...current, { email: email.trim(), events: ['confirmed', 'changed', 'monthly_export'] }],
      }),
    });
    setEmail('');
    setSaved('Notification recipients updated.');
    await qc.invalidateQueries({ queryKey: ['client-emails'] });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Notification emails</h1>
          <p>Choose who receives joining confirmation, record change and monthly export emails.</p>
        </div>
      </div>
      {saved && <div className="chip ok">{saved}</div>}
      <section className="card" style={{ maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form onSubmit={addEmail} style={{ display: 'flex', gap: 8 }}>
          <input type="email" className="input" placeholder="hr@factory.example" value={email} onChange={(e) => setEmail(e.target.value)} required />
          <button type="submit" className="btn primary">Add</button>
        </form>
        {settings.data?.items.map((item) => (
          <div key={item.id} style={{ padding: '10px 0', borderTop: '1px solid var(--line-2)', display: 'flex', justifyContent: 'space-between' }}>
            <b>{item.email}</b>
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>{item.events.join(', ')}</span>
          </div>
        ))}
      </section>
    </>
  );
}
