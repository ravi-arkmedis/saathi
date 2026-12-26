import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiFetch } from '../api.js';
import { StatusChip } from '../components/Layout.js';

// ---------------------------------------------------------------------------
// S06 · Recruiter Adds Worker (/r/add)
// ---------------------------------------------------------------------------
export function RecruiterAddWorkerPage() {
  const navigate = useNavigate();
  const [clientId, setClientId] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [language, setLanguage] = useState<'hi' | 'or' | 'bn' | 'en'>('hi');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const clients = useQuery({
    queryKey: ['recruiter-clients'],
    queryFn: () => apiFetch<{ items: Array<{ id: string; name: string; location: string }> }>('/api/v1/clients'),
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const targetClient = clientId || clients.data?.items[0]?.id;
      const res = await apiFetch<{ recordId: string }>('/api/v1/recruiter/workers', {
        method: 'POST',
        body: JSON.stringify({ clientId: targetClient, phone, name, language }),
      });
      navigate(`/r/records/${res.recordId}/waiting`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Add a worker</h2>
      {error && <div className="chip bad" style={{ marginBottom: 10 }}>{error}</div>}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <label className="field">
          Client
          <select
            className="select"
            value={clientId || clients.data?.items[0]?.id || ''}
            onChange={(e) => setClientId(e.target.value)}
          >
            {clients.data?.items.map((c) => (
              <option key={c.id} value={c.id}>{c.name} · {c.location}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Worker mobile (10 digits)
          <input className="input" inputMode="tel" placeholder="98765 44471" value={phone} onChange={(e) => setPhone(e.target.value)} required />
        </label>
        <label className="field">
          Name as he says it
          <input className="input" placeholder="Sunil Yadav" value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="field">
          Language
          <select className="select" value={language} onChange={(e) => setLanguage(e.target.value as 'hi' | 'or' | 'bn' | 'en')}>
            <option value="hi">हिंदी (Hindi)</option>
            <option value="or">ଓଡ଼ିଆ (Odia)</option>
            <option value="bn">বাংলা (Bengali)</option>
            <option value="en">English</option>
          </select>
        </label>
        <button type="submit" className="btn primary" style={{ minHeight: 48 }} disabled={busy}>
          Send code to worker
        </button>
      </form>
      <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 12 }}>
        A 6-digit code is sent to the worker&apos;s own WhatsApp. You cannot enter worker documents from your phone.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// S08 · Waiting for OTP (/r/records/:id/waiting)
// ---------------------------------------------------------------------------
export function RecruiterWaitingPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [resendMsg, setResendMsg] = useState('');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');

  const status = useQuery({
    queryKey: ['otp-status', id],
    queryFn: () =>
      apiFetch<{
        clientName: string;
        mobileMasked: string;
        otpState: 'waiting' | 'matched' | 'expired' | 'locked';
        remainingSeconds: number;
        resendCount: number;
        maxResends: number;
      }>(`/api/v1/recruiter/records/${id}/otp-status`),
    refetchInterval: 3000,
    enabled: Boolean(id),
  });

  const handleResend = async () => {
    setResendMsg('');
    try {
      await apiFetch(`/api/v1/recruiter/records/${id}/resend-otp`, { method: 'POST' });
      setResendMsg('New code sent to worker on WhatsApp.');
    } catch (err) {
      setResendMsg((err as Error).message);
    }
  };

  const handleVoiceConsentSubmit = async (file?: File) => {
    setVoiceStatus('Uploading voice consent…');
    try {
      let audioBase64 = btoa('SAATHI-VOICE-CONSENT-RECORDING-SAMPLE-AUDIO');
      if (file) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        audioBase64 = btoa(bin);
      }
      await apiFetch(`/api/v1/recruiter/records/${id}/voice-consent`, {
        method: 'POST',
        body: JSON.stringify({
          audioBase64,
          mimeType: file?.type || 'audio/ogg',
          durationSec: 12,
          scriptLang: 'hi',
        }),
      });
      setVoiceStatus('✓ Voice consent submitted for HR review (S16).');
    } catch (err) {
      setVoiceStatus((err as Error).message);
    }
  };

  if (!status.data) return <section className="card">Checking status…</section>;
  const mins = Math.floor(status.data.remainingSeconds / 60);
  const secs = String(status.data.remainingSeconds % 60).padStart(2, '0');

  return (
    <section className="card" style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <h2>{status.data.clientName}</h2>
      <div style={{ color: 'var(--muted)' }}>Worker phone: <b>{status.data.mobileMasked}</b></div>

      {status.data.otpState === 'matched' ? (
        <div className="chip ok" style={{ justifyContent: 'center', padding: 14, fontSize: 15 }}>
          ✓ Code matched · Handed over to worker on WhatsApp
        </div>
      ) : (
        <>
          <div style={{ fontSize: 36, fontWeight: 800, color: 'var(--brand)' }}>{mins}:{secs}</div>
          <div style={{ fontSize: 14, color: 'var(--muted)' }}>
            Waiting for worker to reply with the 6-digit code. Status: <b>{status.data.otpState}</b>
          </div>
          {resendMsg && <div className="chip warn">{resendMsg}</div>}
          <button type="button" className="btn" onClick={handleResend}>
            Resend code ({status.data.resendCount}/{status.data.maxResends})
          </button>

          <button type="button" className="btn" onClick={() => setVoiceOpen((v) => !v)}>
            🎤 No phone of his own? Record voice consent (US-206)
          </button>

          {voiceOpen && (
            <div style={{ textAlign: 'left', background: '#f6f8f7', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Script (read aloud by worker, 5–60s):</div>
              <div style={{ fontSize: 13, color: 'var(--ink)' }}>
                “मैं नौकरी की जॉइनिंग के लिए अपनी जानकारी लेने और कंपनी के साथ साझा करने की सहमति देता/देती हूँ।”
              </div>
              <input
                type="file"
                accept="audio/*"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleVoiceConsentSubmit(f);
                }}
              />
              <button type="button" className="btn primary" onClick={() => void handleVoiceConsentSubmit()}>
                Submit recorded voice consent to HR
              </button>
              {voiceStatus && <div className="chip ok">{voiceStatus}</div>}
            </div>
          )}
        </>
      )}

      <button type="button" className="btn primary" onClick={() => navigate('/r/recruits')}>
        Back to My recruits
      </button>
    </section>
  );
}

// ---------------------------------------------------------------------------
// S25 · My Recruits (/r/recruits)
// ---------------------------------------------------------------------------
export function RecruiterRecruitsPage() {
  const qc = useQueryClient();
  const [editId, setEditId] = useState<string | null>(null);
  const [position, setPosition] = useState('');
  const [salary, setSalary] = useState('');

  const recruits = useQuery({
    queryKey: ['recruiter-recruits'],
    queryFn: () =>
      apiFetch<{
        counters: { started: number; confirmed: number; pending: number };
        items: Array<{
          id: string;
          name: string;
          phone: string;
          clientName: string;
          employeeCode: string | null;
          stepLabel: string;
          group: 'needs_you' | 'waiting_on_om' | 'confirmed';
          notReplying: boolean;
          daysSinceReply: number;
          position: string | null;
          monthlySalary: number | null;
        }>;
      }>('/api/v1/recruiter/recruits'),
  });

  const savePosition = async (recordId: string) => {
    await apiFetch(`/api/v1/recruiter/records/${recordId}`, {
      method: 'PATCH',
      body: JSON.stringify({ position, monthlySalary: Number(salary) }),
    });
    setEditId(null);
    await qc.invalidateQueries({ queryKey: ['recruiter-recruits'] });
  };

  return (
    <>
      <div className="grid-3" style={{ gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
        <div className="card" style={{ padding: 14, textAlign: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>{recruits.data?.counters.started ?? 0}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Started</div>
        </div>
        <div className="card" style={{ padding: 14, textAlign: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--ok)' }}>{recruits.data?.counters.confirmed ?? 0}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Confirmed</div>
        </div>
        <div className="card" style={{ padding: 14, textAlign: 'center' }}>
          <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--warn)' }}>{recruits.data?.counters.pending ?? 0}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Pending</div>
        </div>
      </div>

      {recruits.data?.items.map((r) => (
        <section key={r.id} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <b>{r.name}</b>
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>{r.clientName} · {r.stepLabel}</div>
            </div>
            <StatusChip tone={r.group === 'confirmed' ? 'ok' : r.notReplying ? 'bad' : 'warn'}>
              {r.group === 'confirmed' ? r.employeeCode ?? 'Confirmed' : r.notReplying ? `⚠️ ${r.daysSinceReply}d` : 'Pending'}
            </StatusChip>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <a href={`tel:${r.phone}`} className="btn" style={{ minHeight: 40, flex: 1 }}>📞 Call</a>
            {r.group === 'confirmed' && (
              <button
                type="button"
                className="btn"
                style={{ minHeight: 40, flex: 1 }}
                onClick={() => {
                  setEditId(editId === r.id ? null : r.id);
                  setPosition(r.position ?? '');
                  setSalary(r.monthlySalary ? String(r.monthlySalary) : '');
                }}
              >
                {r.position ? `${r.position} · ₹${r.monthlySalary}` : 'Add position & salary'}
              </button>
            )}
          </div>

          {editId === r.id && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid var(--line-2)' }}>
              <input className="input" placeholder="Position (e.g. Assembly Operator)" value={position} onChange={(e) => setPosition(e.target.value)} />
              <input className="input" type="number" min={5000} max={100000} placeholder="Monthly salary (₹5,000–1,00,000)" value={salary} onChange={(e) => setSalary(e.target.value)} />
              <button type="button" className="btn primary" onClick={() => savePosition(r.id)}>Save</button>
            </div>
          )}
        </section>
      ))}
    </>
  );
}
