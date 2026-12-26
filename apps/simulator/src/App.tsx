import React, { useEffect, useRef, useState } from 'react';

interface AgencyNumber {
  id: string;
  phoneNumberId: string;
  displayNumber: string;
  displayName: string;
  agencyId: string | null;
  agencyName: string;
}

interface OutboundMessage {
  kind: 'text' | 'buttons' | 'list' | 'document' | 'audio' | 'image' | 'template';
  body?: string;
  footer?: string;
  buttons?: { id: string; title: string }[];
  button?: string;
  sections?: { title?: string; rows: { id: string; title: string; description?: string }[] }[];
  filename?: string;
  caption?: string;
  name?: string;
  language?: string;
  renderedText?: string;
}

interface SimEvent {
  id: string;
  phoneNumberId: string;
  phone: string;
  direction: 'inbound' | 'outbound';
  timestamp: string;
  outbound?: OutboundMessage;
  inbound?: { kind: string; text?: string; id?: string; title?: string; filename?: string };
}

interface MailboxItem {
  id: string;
  kind: 'email' | 'sms';
  to: string[];
  subject?: string;
  body: string;
  createdAt: string;
}

interface PhonePreset {
  phone: string;
  label: string;
  role: 'worker' | 'recruiter';
}

const DEFAULT_PHONES: PhonePreset[] = [
  { phone: '+919000044471', label: 'Sunil Yadav (Worker)', role: 'worker' },
  { phone: '+919000044474', label: 'Gopal Das (Worker)', role: 'worker' },
  { phone: '+919000000009', label: 'Manoj Sharma (Recruiter)', role: 'recruiter' },
  { phone: '+919000000007', label: 'Priya Nair (Manager)', role: 'recruiter' },
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

export function App() {
  const [numbers, setNumbers] = useState<AgencyNumber[]>([]);
  const [selectedNumberId, setSelectedNumberId] = useState('sim_phone_om_001');
  const [phones, setPhones] = useState<PhonePreset[]>(DEFAULT_PHONES);
  const [selectedPhone, setSelectedPhone] = useState('+919000044471');
  const [newPhoneInput, setNewPhoneInput] = useState('');
  const [messages, setMessages] = useState<SimEvent[]>([]);
  const [composerText, setComposerText] = useState('');
  const [clockIso, setClockIso] = useState(new Date().toISOString());
  const [mailbox, setMailbox] = useState<MailboxItem[]>([]);
  const [busy, setBusy] = useState(false);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const activeNumber = numbers.find((n) => n.phoneNumberId === selectedNumberId);

  const loadThread = async (numId: string, phone: string) => {
    const res = await fetch(
      `/api/v1/dev/simulator/threads?phoneNumberId=${encodeURIComponent(numId)}&phone=${encodeURIComponent(phone)}`,
    );
    if (res.ok) {
      const data = (await res.json()) as { messages: SimEvent[]; clockIso: string };
      setMessages(data.messages);
      setClockIso(data.clockIso);
    }
  };

  const loadMailbox = async () => {
    const res = await fetch('/api/v1/dev/mailbox');
    if (res.ok) {
      const data = (await res.json()) as { items: MailboxItem[] };
      setMailbox(data.items);
    }
  };

  useEffect(() => {
    fetch('/api/v1/dev/simulator/numbers')
      .then((r) => r.json())
      .then((d: { numbers: AgencyNumber[]; clockIso: string }) => {
        setNumbers(d.numbers);
        if (d.numbers[0]) setSelectedNumberId(d.numbers[0].phoneNumberId);
        setClockIso(d.clockIso);
      })
      .catch(() => {});
    loadMailbox().catch(() => {});
  }, []);

  useEffect(() => {
    loadThread(selectedNumberId, selectedPhone).catch(() => {});
  }, [selectedNumberId, selectedPhone]);

  useEffect(() => {
    const es = new EventSource('/api/v1/dev/simulator/stream');
    es.addEventListener('message', (ev) => {
      const parsed = JSON.parse((ev as MessageEvent).data) as SimEvent;
      if (parsed.phoneNumberId === selectedNumberId && parsed.phone === selectedPhone) {
        setMessages((prev) => (prev.some((x) => x.id === parsed.id) ? prev : [...prev, parsed]));
      }
    });
    return () => es.close();
  }, [selectedNumberId, selectedPhone]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const sendInbound = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/dev/simulator/inbound', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phoneNumberId: selectedNumberId,
          fromPhone: selectedPhone,
          ...payload,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { thread: SimEvent[] };
        setMessages(data.thread);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSendText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const txt = composerText.trim();
    if (!txt) return;
    setComposerText('');
    await sendInbound({ kind: 'text', text: txt });
  };

  const handleFileUpload = async (
    kind: 'image' | 'document' | 'audio',
    file: File | undefined,
  ) => {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
    const base64Data = btoa(binary);
    await sendInbound({
      kind,
      mimeType: file.type || (kind === 'image' ? 'image/png' : kind === 'document' ? 'application/pdf' : 'audio/ogg'),
      filename: file.name,
      base64Data,
    });
  };

  const jumpClock = async (advanceHours?: number, reset?: boolean) => {
    const res = await fetch('/api/v1/dev/simulator/clock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        advanceHours,
        reset,
        phoneNumberId: selectedNumberId,
        phone: selectedPhone,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { clockIso: string };
      setClockIso(data.clockIso);
      await loadThread(selectedNumberId, selectedPhone);
    }
  };

  const triggerAlert = async (kind: 'recruiter_pending' | 'manager_rollup') => {
    const targetPhone = kind === 'recruiter_pending' ? '+919000000009' : '+919000000007';
    await fetch('/api/v1/dev/simulator/trigger-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumberId: selectedNumberId, recruiterPhone: targetPhone, kind }),
    });
    setSelectedPhone(targetPhone);
    await loadThread(selectedNumberId, targetPhone);
  };

  const addPhone = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPhoneInput.trim();
    if (!clean) return;
    const formatted = clean.startsWith('+') ? clean : `+91${clean.replace(/\D/g, '')}`;
    if (!phones.some((p) => p.phone === formatted)) {
      setPhones((prev) => [{ phone: formatted, label: `${formatted} (Custom)`, role: 'worker' }, ...prev]);
    }
    setSelectedPhone(formatted);
    setNewPhoneInput('');
  };

  return (
    <div className="sim-shell">
      {/* Left sidebar: agency number & simulated phones */}
      <aside className="sim-sidebar">
        <div className="sim-header">
          <h1>Saathi Simulator</h1>
          <p>Dev/staging WhatsApp engine · no Meta creds required</p>
        </div>

        <div className="sim-section">
          <label className="sim-label">Agency WhatsApp Number</label>
          <select
            className="sim-select"
            value={selectedNumberId}
            onChange={(e) => setSelectedNumberId(e.target.value)}
          >
            {numbers.length === 0 ? (
              <option value="sim_phone_om_001">OM Group · Workforce</option>
            ) : (
              numbers.map((n) => (
                <option key={n.phoneNumberId} value={n.phoneNumberId}>
                  {n.displayName} ({n.displayNumber})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="sim-section">
          <label className="sim-label">Add Simulated Phone</label>
          <form onSubmit={addPhone} style={{ display: 'flex', gap: 6 }}>
            <input
              className="sim-input"
              placeholder="+91 98765 44471"
              value={newPhoneInput}
              onChange={(e) => setNewPhoneInput(e.target.value)}
            />
            <button type="submit" className="tool-btn primary">
              Add
            </button>
          </form>
        </div>

        <div className="sim-phone-list">
          <span className="sim-label" style={{ padding: '4px 6px' }}>
            Simulated Phones
          </span>
          {phones.map((p) => (
            <button
              key={p.phone}
              type="button"
              className={`sim-phone-item ${selectedPhone === p.phone ? 'active' : ''}`}
              onClick={() => setSelectedPhone(p.phone)}
            >
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>{p.label}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>{p.phone}</div>
              </div>
              <span className={`sim-chip ${p.role}`}>{p.role}</span>
            </button>
          ))}
        </div>
      </aside>

      {/* Center: WhatsApp Mobile Chat Device */}
      <main className="sim-chat-stage">
        <div className="wa-device">
          <div className="wa-topbar">
            <span className="wa-avatar">OM</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 16 }}>
                {activeNumber?.displayName ?? 'OM Group · Workforce'}
              </div>
              <div style={{ fontSize: 12.5, opacity: 0.85 }}>
                Business account · Chatting as {selectedPhone}
              </div>
            </div>
          </div>

          <div className="wa-messages" ref={scrollRef}>
            {messages.length === 0 && (
              <div
                style={{
                  alignSelf: 'center',
                  background: '#fff8d6',
                  color: '#5c4a00',
                  fontSize: 12.5,
                  padding: '8px 12px',
                  borderRadius: 8,
                  textAlign: 'center',
                  marginTop: 24,
                }}
              >
                Send <b>JOIN CLI01-MS</b> (or click the quick preset on the right) to start worker onboarding.
              </div>
            )}

            {messages.map((ev) => {
              if (ev.direction === 'inbound') {
                const label =
                  ev.inbound?.text ??
                  ev.inbound?.title ??
                  (ev.inbound?.kind === 'image'
                    ? '📷 Photo uploaded (processed in memory)'
                    : ev.inbound?.kind === 'document'
                      ? `📄 ${ev.inbound.filename ?? 'Document uploaded'}`
                      : '🎤 Voice note');
                return (
                  <div key={ev.id} className="wa-bubble in">
                    {label}
                    <div className="wa-time">{formatTime(ev.timestamp)} ✓✓</div>
                  </div>
                );
              }

              const out = ev.outbound;
              if (!out) return null;

              return (
                <div
                  key={ev.id}
                  className={`wa-bubble out ${out.kind === 'template' ? 'template' : ''}`}
                >
                  <div className="wa-bubble-body">
                    {out.kind === 'template' && (
                      <div className="wa-template-tag">Template · {out.name} ({out.language})</div>
                    )}
                    {out.kind === 'document' && <div>📄 <b>{out.filename}</b></div>}
                    {out.kind === 'audio' && <div>🔊 Voice prompt audio</div>}
                    <div>{out.renderedText ?? out.body ?? out.caption}</div>
                    {out.footer && <div className="wa-footer-note">{out.footer}</div>}
                    <div className="wa-time">{formatTime(ev.timestamp)}</div>
                  </div>

                  {out.kind === 'buttons' &&
                    out.buttons?.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        className="wa-action-btn"
                        disabled={busy}
                        onClick={() => sendInbound({ kind: 'button_reply', id: b.id, title: b.title })}
                      >
                        {b.title}
                      </button>
                    ))}

                  {out.kind === 'list' &&
                    out.sections?.flatMap((sec) =>
                      sec.rows.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          className="wa-action-btn"
                          disabled={busy}
                          onClick={() => sendInbound({ kind: 'list_reply', id: r.id, title: r.title })}
                        >
                          {r.title}
                        </button>
                      )),
                    )}
                </div>
              );
            })}
          </div>

          <form className="wa-composer" onSubmit={handleSendText}>
            <button
              type="button"
              className="wa-btn-pill"
              onClick={() => sendInbound({ kind: 'text', text: 'मेनू' })}
            >
              ☰ मेनू
            </button>
            <input
              className="sim-input"
              style={{ borderRadius: 22 }}
              placeholder="संदेश लिखें / Type message..."
              value={composerText}
              onChange={(e) => setComposerText(e.target.value)}
            />
            <button
              type="button"
              className="wa-btn-icon"
              title="Upload Image (Aadhaar QR / PAN)"
              onClick={() => imageInputRef.current?.click()}
            >
              📷
            </button>
            <button
              type="button"
              className="wa-btn-icon"
              title="Upload PDF (e-Aadhaar)"
              onClick={() => pdfInputRef.current?.click()}
            >
              📄
            </button>
            <button
              type="button"
              className="wa-btn-icon"
              title="Upload Voice Note"
              onClick={() => audioInputRef.current?.click()}
            >
              🎤
            </button>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                handleFileUpload('image', e.target.files?.[0]).catch(() => {});
                e.target.value = '';
              }}
            />
            <input
              ref={pdfInputRef}
              type="file"
              accept="application/pdf"
              hidden
              onChange={(e) => {
                handleFileUpload('document', e.target.files?.[0]).catch(() => {});
                e.target.value = '';
              }}
            />
            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*"
              hidden
              onChange={(e) => {
                handleFileUpload('audio', e.target.files?.[0]).catch(() => {});
                e.target.value = '';
              }}
            />
          </form>
        </div>
      </main>

      {/* Right panel: Quick actions, Clock Jump & Dev Mailbox */}
      <aside className="sim-tools">
        <div className="sim-section">
          <span className="sim-label">Quick Worker Flows</span>
          <div className="tool-btn-row">
            <button
              type="button"
              className="tool-btn primary"
              onClick={() => sendInbound({ kind: 'text', text: 'JOIN CLI01-MS' })}
            >
              Send JOIN CLI01-MS
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => sendInbound({ kind: 'text', text: 'menu' })}
            >
              Open Menu
            </button>
          </div>
        </div>

        <div className="sim-section">
          <span className="sim-label">Simulated Clock (Reminders)</span>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
            {new Date(clockIso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
          </div>
          <div className="tool-btn-row">
            <button type="button" className="tool-btn" onClick={() => jumpClock(4)}>
              +4h
            </button>
            <button type="button" className="tool-btn" onClick={() => jumpClock(24)}>
              +24h
            </button>
            <button type="button" className="tool-btn" onClick={() => jumpClock(72)}>
              +72h
            </button>
            <button type="button" className="tool-btn" onClick={() => jumpClock(undefined, true)}>
              Reset
            </button>
          </div>
        </div>

        <div className="sim-section">
          <span className="sim-label">Recruiter / Manager Alerts</span>
          <div className="tool-btn-row">
            <button type="button" className="tool-btn" onClick={() => triggerAlert('recruiter_pending')}>
              10:00 Recruiter Alert
            </button>
            <button type="button" className="tool-btn" onClick={() => triggerAlert('manager_rollup')}>
              Manager Roll-up
            </button>
          </div>
        </div>

        <div className="sim-section" style={{ flex: 1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span className="sim-label" style={{ marginBottom: 0 }}>Dev SMS / Email Inbox</span>
            <button type="button" className="tool-btn" onClick={() => loadMailbox()}>
              Refresh
            </button>
          </div>
          {mailbox.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              No fake SMS/emails yet. Trigger staff login OTP to see codes here.
            </div>
          ) : (
            mailbox.slice(0, 10).map((m) => (
              <div key={m.id} className="mailbox-item">
                <div style={{ fontWeight: 700 }}>
                  [{m.kind.toUpperCase()}] {m.subject ?? ''}
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 11.5 }}>To: {m.to.join(', ')}</div>
                <div style={{ marginTop: 4 }}>{m.body}</div>
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
