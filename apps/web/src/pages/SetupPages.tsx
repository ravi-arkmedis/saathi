import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

const ALL_DOC_TYPES = [
  { docType: 'aadhaar', label: 'Aadhaar (QR read)', note: 'Always asked', locked: true },
  { docType: 'pan', label: 'PAN card', note: '', locked: false },
  { docType: 'marksheet_10', label: '10th marksheet', note: 'Year and % asked', locked: false },
  { docType: 'bank', label: 'Bank details (typed)', note: 'Always asked', locked: true },
  { docType: 'marksheet_12', label: '12th marksheet', note: 'Year and % asked', locked: false },
  { docType: 'photo', label: 'Passport photo', note: '', locked: false },
  { docType: 'driving_licence', label: 'Driving licence', note: '', locked: false },
] as const;

// ---------------------------------------------------------------------------
// S02 · Companies and Clients (/setup/clients)
// ---------------------------------------------------------------------------
export function ClientsPage() {
  const [selectedCompany, setSelectedCompany] = useState<string>('');
  const [search, setSearch] = useState('');

  const companies = useQuery({
    queryKey: ['companies'],
    queryFn: () =>
      apiFetch<{ items: Array<{ id: string; name: string; status: string; clientCount: number }> }>(
        '/api/v1/companies',
      ),
  });

  const clients = useQuery({
    queryKey: ['clients', selectedCompany, search],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (selectedCompany) qs.set('companyId', selectedCompany);
      if (search) qs.set('q', search);
      return apiFetch<{
        items: Array<{
          id: string;
          name: string;
          location: string;
          companyName: string;
          codePrefix: string;
          nextCodeNumber: number;
          documentsAsked: string[];
          payslipDay: number;
          recruiterCount: number;
          joinedThisMonth: number;
          status: string;
        }>;
      }>(`/api/v1/clients?${qs.toString()}`);
    },
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Companies and clients</h1>
          <p>OM Group staffing entities, factories, document checklists and payslip schedules.</p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '280px minmax(0,1fr)', gap: 20, alignItems: 'start' }}>
        <section className="card">
          <h2>Staffing partner</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <button
              type="button"
              className={`btn ${selectedCompany === '' ? 'primary' : ''}`}
              style={{ justifyContent: 'space-between' }}
              onClick={() => setSelectedCompany('')}
            >
              <span>All companies</span>
              <span>{companies.data?.items.reduce((s, c) => s + c.clientCount, 0) ?? 0}</span>
            </button>
            {companies.data?.items.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`btn ${selectedCompany === c.id ? 'primary' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => setSelectedCompany(c.id)}
              >
                <span>{c.name}</span>
                <span>{c.clientCount}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
            <input
              className="input"
              style={{ maxWidth: 320 }}
              placeholder="Search client, location or prefix…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Code series</th>
                  <th>Documents</th>
                  <th>Payslip day</th>
                  <th>Recruiters</th>
                  <th>Joined (mo)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {clients.data?.items.map((cl) => (
                  <tr key={cl.id}>
                    <td>
                      <Link to={`/setup/clients/${cl.id}`} style={{ fontWeight: 700 }}>
                        {cl.name}
                      </Link>
                      <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                        {cl.location} · {cl.companyName}
                      </div>
                    </td>
                    <td>
                      <b>{cl.codePrefix}</b>-{String(cl.nextCodeNumber).padStart(4, '0')}
                    </td>
                    <td>{cl.documentsAsked.join(', ')}</td>
                    <td>{cl.payslipDay}th</td>
                    <td>{cl.recruiterCount}</td>
                    <td>{cl.joinedThisMonth}</td>
                    <td>
                      <StatusChip tone={cl.status === 'active' ? 'ok' : 'mute'}>{cl.status}</StatusChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// S03 · Client Control Panel (/setup/clients/:id)
// ---------------------------------------------------------------------------
export function ClientControlPanelPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [savedMsg, setSavedMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const detail = useQuery({
    queryKey: ['client', id],
    queryFn: () =>
      apiFetch<{
        id: string;
        name: string;
        location: string;
        codePrefix: string;
        nextCodeNumber: number;
        codePrefixLocked: boolean;
        payslipDay: number;
        monthEndDay: number;
        clientHrEmails: string[];
        approverStep1UserId: string;
        approverStep2UserId: string;
        salaryStructureEnabled: boolean;
        googleSheetEnabled: boolean;
        documentRules: Array<{ docType: string; required: boolean; order: number }>;
        formRules: Array<{ formTemplateId: string; consentMethod: string; order: number; formTemplate: { name: string } }>;
        recruiterClients: Array<{ id: string; shortCode: string; recruiter: { name: string } }>;
        clientHrUsers: Array<{ id: string; name: string; mobileMasked: string; email: string | null }>;
      }>(`/api/v1/clients/${id}`),
    enabled: Boolean(id),
  });

  const users = useQuery({
    queryKey: ['users'],
    queryFn: () =>
      apiFetch<{ items: Array<{ id: string; name: string; roles: string[] }> }>('/api/v1/users'),
  });

  const [selectedDocs, setSelectedDocs] = useState<string[]>(['aadhaar', 'pan', 'marksheet_10', 'bank']);
  const [formMethods, setFormMethods] = useState<Record<string, string>>({});
  const [payslipDay, setPayslipDay] = useState(7);
  const [salaryEnabled, setSalaryEnabled] = useState(true);
  const [sheetEnabled, setSheetEnabled] = useState(false);
  const [step1Id, setStep1Id] = useState('');
  const [step2Id, setStep2Id] = useState('');
  const [hrEmails, setHrEmails] = useState('');

  useEffect(() => {
    if (!detail.data) return;
    setSelectedDocs(detail.data.documentRules.filter((d) => d.required).map((d) => d.docType));
    const fm: Record<string, string> = {};
    for (const r of detail.data.formRules) fm[r.formTemplateId] = r.consentMethod;
    setFormMethods(fm);
    setPayslipDay(detail.data.payslipDay);
    setSalaryEnabled(detail.data.salaryStructureEnabled);
    setSheetEnabled(detail.data.googleSheetEnabled);
    setStep1Id(detail.data.approverStep1UserId);
    setStep2Id(detail.data.approverStep2UserId);
    setHrEmails(detail.data.clientHrEmails.join(', '));
  }, [detail.data]);

  const toggleDoc = (docType: string, locked: boolean) => {
    if (locked) return;
    setSelectedDocs((prev) =>
      prev.includes(docType) ? prev.filter((x) => x !== docType) : [...prev, docType],
    );
  };

  const docCountValid = selectedDocs.length >= 2 && selectedDocs.length <= 4;
  const approversValid = step1Id !== '' && step2Id !== '' && step1Id !== step2Id;

  const handleSave = async () => {
    if (!detail.data) return;
    setErrorMsg('');
    setSavedMsg('');
    try {
      const orderedDocs = [
        'aadhaar',
        ...selectedDocs.filter((d) => d !== 'aadhaar'),
      ];
      await apiFetch(`/api/v1/clients/${detail.data.id}/document-rules`, {
        method: 'PUT',
        body: JSON.stringify({
          rules: orderedDocs.map((docType, idx) => ({ docType, required: true, order: idx + 1 })),
        }),
      });
      await apiFetch(`/api/v1/clients/${detail.data.id}/form-rules`, {
        method: 'PUT',
        body: JSON.stringify({
          rules: detail.data.formRules.map((fr, idx) => ({
            formTemplateId: fr.formTemplateId,
            consentMethod: formMethods[fr.formTemplateId] ?? fr.consentMethod,
            order: idx + 1,
          })),
        }),
      });
      await apiFetch(`/api/v1/clients/${detail.data.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          payslipDay,
          salaryStructureEnabled: salaryEnabled,
          googleSheetEnabled: sheetEnabled,
          approverStep1UserId: step1Id,
          approverStep2UserId: step2Id,
          clientHrEmails: hrEmails.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      setSavedMsg('Saved! Applies to new joiners from the next message.');
      await qc.invalidateQueries({ queryKey: ['client', id] });
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  if (!detail.data) return <div className="card">Loading client control panel…</div>;
  const approverList = users.data?.items.filter((u) => u.roles.includes('approver')) ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            {detail.data.name} · {detail.data.codePrefix}
          </h1>
          <p>Control panel. Changes apply to new joiners from the next message.</p>
        </div>
        <button
          type="button"
          className="btn primary"
          disabled={!docCountValid || !approversValid}
          onClick={handleSave}
        >
          Save changes
        </button>
      </div>

      {savedMsg && <div className="chip ok">{savedMsg}</div>}
      {errorMsg && <div className="chip bad">{errorMsg}</div>}
      {!docCountValid && <div className="chip bad">Pick between 2 and 4 documents.</div>}
      {!approversValid && <div className="chip bad">Step-1 and Step-2 approvers must be two different users.</div>}

      <div className="grid-3">
        <section className="card">
          <h2>1 · Documents the worker sends</h2>
          <p style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 0 }}>
            Pick 2 to 4. Asked one at a time, Aadhaar always first. {selectedDocs.length} of 4 picked.
          </p>
          {ALL_DOC_TYPES.map((d) => {
            const checked = selectedDocs.includes(d.docType);
            return (
              <label
                key={d.docType}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '10px 0',
                  borderTop: '1px solid var(--line-2)',
                  cursor: d.locked ? 'default' : 'pointer',
                }}
              >
                <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={d.locked}
                    onChange={() => toggleDoc(d.docType, d.locked)}
                  />
                  {d.label}
                </span>
                <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>{d.note}</span>
              </label>
            );
          })}
        </section>

        <section className="card">
          <h2>2 · How each form is accepted</h2>
          <p style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 0 }}>
            Set per form. The worker sees only the method chosen here.
          </p>
          {detail.data.formRules.map((fr) => {
            const active = formMethods[fr.formTemplateId] ?? fr.consentMethod;
            return (
              <div
                key={fr.formTemplateId}
                style={{
                  padding: '10px 0',
                  borderTop: '1px solid var(--line-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span style={{ fontWeight: 600 }}>{fr.formTemplate.name}</span>
                <div className="seg">
                  {[
                    { id: 'otp', label: 'OTP code' },
                    { id: 'drawn_signature', label: 'Drawn signature' },
                    { id: 'aadhaar_esign', label: 'eSign (after pilot)' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={active === opt.id ? 'active' : ''}
                      onClick={() => setFormMethods((m) => ({ ...m, [fr.formTemplateId]: opt.id }))}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2>3 · Pay, people and codes</h2>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Send salary structure on day 1</span>
            <input type="checkbox" checked={salaryEnabled} onChange={(e) => setSalaryEnabled(e.target.checked)} />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Sync confirmed rows to Google Sheet</span>
            <input type="checkbox" checked={sheetEnabled} onChange={(e) => setSheetEnabled(e.target.checked)} />
          </label>
          <label className="field">
            Payslip day (1–28)
            <input
              type="number"
              min={1}
              max={28}
              className="input"
              value={payslipDay}
              onChange={(e) => setPayslipDay(Number(e.target.value))}
            />
          </label>
          <label className="field">
            Client HR notification emails (comma-separated)
            <input className="input" value={hrEmails} onChange={(e) => setHrEmails(e.target.value)} />
          </label>
          <label className="field">
            Step-1 Approver
            <select className="select" value={step1Id} onChange={(e) => setStep1Id(e.target.value)}>
              {approverList.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Step-2 Approver (must differ)
            <select className="select" value={step2Id} onChange={(e) => setStep2Id(e.target.value)}>
              {approverList.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </label>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>Employee code series</div>
            <div style={{ marginTop: 4, padding: '8px 12px', border: '1px solid var(--line)', borderRadius: 10 }}>
              <b>{detail.data.codePrefix}</b>-0001 · next code{' '}
              <b>{detail.data.codePrefix}-{String(detail.data.nextCodeNumber).padStart(4, '0')}</b>{' '}
              {detail.data.codePrefixLocked && <StatusChip tone="mute">Locked</StatusChip>}
            </div>
          </div>
        </section>
      </div>

      <section className="card">
        <h2>Recruiter QRs &amp; Posters for {detail.data.name}</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Recruiter</th>
                <th>JOIN Code</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {detail.data.recruiterClients.map((rc) => (
                <tr key={rc.id}>
                  <td><b>{rc.recruiter.name}</b></td>
                  <td><code>JOIN {detail.data.codePrefix}-{rc.shortCode}</code></td>
                  <td>
                    <a
                      className="btn"
                      href={`/api/v1/recruiter-clients/${rc.id}/poster.pdf`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Download A5 QR poster
                    </a>
                  </td>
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
// S04 · Recruiters & Managers (/setup/recruiters)
// ---------------------------------------------------------------------------
export function RecruitersPage() {
  const recruiters = useQuery({
    queryKey: ['recruiters'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          name: string;
          mobileMasked: string;
          managesTeam: boolean;
          managerName: string | null;
          status: string;
          joinedThisMonth: number;
          pendingNow: number;
          clients: Array<{ recruiterClientId: string; joinCode: string; clientName: string }>;
        }>;
      }>('/api/v1/recruiters'),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Recruiters and managers</h1>
          <p>Field recruiters, assigned clients, reporting managers and QR poster downloads.</p>
        </div>
      </div>

      <section className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Recruiter</th>
                <th>Clients &amp; QR</th>
                <th>Manager</th>
                <th>Joined (mo)</th>
                <th>Pending</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {recruiters.data?.items.map((r) => (
                <tr key={r.id}>
                  <td>
                    <b>{r.name}</b> {r.managesTeam && <StatusChip tone="warn">Manager</StatusChip>}
                    <div style={{ fontSize: 13, color: 'var(--muted)' }}>{r.mobileMasked}</div>
                  </td>
                  <td>
                    {r.clients.map((c) => (
                      <div key={c.recruiterClientId} style={{ marginBottom: 4 }}>
                        {c.clientName} (<code>{c.joinCode}</code>){' '}
                        <a href={`/api/v1/recruiter-clients/${c.recruiterClientId}/poster.pdf`} target="_blank" rel="noreferrer">
                          Poster PDF
                        </a>
                      </div>
                    ))}
                  </td>
                  <td>{r.managerName ?? '—'}</td>
                  <td>{r.joinedThisMonth}</td>
                  <td>{r.pendingNow}</td>
                  <td>
                    <StatusChip tone={r.status === 'active' ? 'ok' : r.status === 'invited' ? 'warn' : 'mute'}>
                      {r.status}
                    </StatusChip>
                  </td>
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
// Users & Audit Log (US-108, US-705)
// ---------------------------------------------------------------------------
export function UsersPage() {
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () =>
      apiFetch<{
        items: Array<{
          id: string;
          name: string;
          mobileMasked: string;
          email: string | null;
          roles: string[];
          mfaEnabled: boolean;
          status: string;
        }>;
      }>('/api/v1/users'),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Users and roles</h1>
          <p>Agency staff and Client HR logins. Role changes take effect on the next request.</p>
        </div>
      </div>
      <section className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Mobile</th>
                <th>Roles</th>
                <th>2FA</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {users.data?.items.map((u) => (
                <tr key={u.id}>
                  <td><b>{u.name}</b><div style={{ fontSize: 13, color: 'var(--muted)' }}>{u.email ?? ''}</div></td>
                  <td>{u.mobileMasked}</td>
                  <td>{u.roles.join(', ')}</td>
                  <td><StatusChip tone={u.mfaEnabled ? 'ok' : 'mute'}>{u.mfaEnabled ? 'TOTP On' : 'OTP only'}</StatusChip></td>
                  <td><StatusChip tone={u.status === 'active' ? 'ok' : 'warn'}>{u.status}</StatusChip></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function AuditPage() {
  const audit = useQuery({
    queryKey: ['audit'],
    queryFn: () =>
      apiFetch<{
        items: Array<{ id: string; actorType: string; action: string; entity: string; entityId: string | null; at: string; ip: string | null }>;
      }>('/api/v1/audit?limit=100'),
  });

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p>Append-only record of sign-ins, approvals, decisions, sensitive reads and exports.</p>
        </div>
      </div>
      <section className="card">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Actor</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {audit.data?.items.map((a) => (
                <tr key={a.id}>
                  <td>{new Date(a.at).toLocaleString('en-IN')}</td>
                  <td><code>{a.action}</code></td>
                  <td>{a.entity} {a.entityId ? `· ${a.entityId.slice(0, 8)}` : ''}</td>
                  <td>{a.actorType}</td>
                  <td>{a.ip ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
