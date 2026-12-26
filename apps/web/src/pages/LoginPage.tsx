import { STAFF_UI_STRINGS } from '@saathi/i18n';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../api.js';

export function LoginPage({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const navigate = useNavigate();
  const [lang, setLang] = useState<'en' | 'hi'>('en');
  const [mobile, setMobile] = useState('');
  const [step, setStep] = useState<'mobile' | 'otp' | 'totp'>('mobile');
  const [otp, setOtp] = useState('');
  const [totp, setTotp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const str = STAFF_UI_STRINGS[lang];

  const routeByRoles = (roles: string[]) => {
    if (roles.includes('client_hr') && roles.length === 1) navigate('/client/joiners');
    else if (roles.includes('recruiter') && !roles.includes('admin') && !roles.includes('hr'))
      navigate('/r/recruits');
    else if (roles.includes('approver') && !roles.includes('admin')) navigate('/approvals');
    else navigate('/setup/clients');
  };

  const requestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/v1/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ mobile }),
      });
      setStep('otp');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch<{ mfaRequired: boolean; user: { roles: string[] } }>(
        '/api/v1/auth/otp/verify',
        { method: 'POST', body: JSON.stringify({ mobile, code: otp }) },
      );
      if (res.mfaRequired) {
        setStep('totp');
      } else {
        await onSignedIn();
        routeByRoles(res.user.roles);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const verifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiFetch('/api/v1/auth/totp/verify', {
        method: 'POST',
        body: JSON.stringify({ code: totp }),
      });
      await onSignedIn();
      const me = await apiFetch<{ user: { roles: string[] } }>('/api/v1/me');
      routeByRoles(me.user.roles);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
      <div
        style={{
          background: '#075e54',
          color: '#fff',
          padding: 56,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ fontSize: 28, fontWeight: 800 }}>Saathi</div>
        <div>
          <div style={{ fontSize: 42, fontWeight: 800, lineHeight: 1.15 }}>{str.brandTagline}</div>
          <p style={{ fontSize: 17, opacity: 0.85, marginTop: 14 }}>
            For OM HR, approvers, payroll, recruiters and Client HR.
          </p>
        </div>
        <div style={{ fontSize: 14, opacity: 0.75 }}>Workers never sign in here. They use WhatsApp.</div>
      </div>

      <div style={{ display: 'grid', placeItems: 'center', padding: 36 }}>
        <div style={{ width: 420, maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: 18 }}>
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>{str.signIn}</h1>
              <button
                type="button"
                className="btn"
                style={{ minHeight: 36 }}
                onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
              >
                {lang === 'en' ? 'हिंदी' : 'English'}
              </button>
            </div>

            {error && (
              <div className="chip bad" style={{ borderRadius: 10, padding: '8px 12px', whiteSpace: 'normal' }}>
                {error}
              </div>
            )}

            {step === 'mobile' && (
              <form onSubmit={requestOtp} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <label className="field">
                  Mobile number
                  <input
                    className="input"
                    placeholder="+91 90000 00001"
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    required
                  />
                </label>
                <button type="submit" className="btn primary" disabled={busy}>
                  {str.sendCode}
                </button>
              </form>
            )}

            {step === 'otp' && (
              <form onSubmit={verifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ color: '#0e7a4f', fontWeight: 600, fontSize: 14 }}>✓ {str.codeSent}</div>
                <label className="field">
                  Enter the 6-digit code
                  <input
                    className="input"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="123456"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                    required
                  />
                </label>
                <button type="submit" className="btn primary" disabled={busy || otp.length !== 6}>
                  {str.signIn}
                </button>
              </form>
            )}

            {step === 'totp' && (
              <form onSubmit={verifyTotp} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ fontWeight: 600 }}>Authenticator 2FA Code</div>
                <label className="field">
                  6-digit TOTP code
                  <input
                    className="input"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="000000"
                    value={totp}
                    onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
                    required
                  />
                </label>
                <button type="submit" className="btn primary" disabled={busy || totp.length !== 6}>
                  Verify &amp; Sign in
                </button>
              </form>
            )}
          </section>

          <section className="card" style={{ fontSize: 13.5, lineHeight: 1.55 }}>
            <b>Extra step for admin, payroll and approvers</b>
            <br />
            After the code, approve the sign-in in your authenticator app. Sessions end after 30 minutes
            without use. Each sign-in is recorded in the audit log.
          </section>
        </div>
      </div>
    </div>
  );
}
