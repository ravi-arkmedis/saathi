import crypto from 'node:crypto';

export type Lang = 'hi' | 'or' | 'bn' | 'en';

// Channel-neutral OutboundMessage union (SPEC Section 12.8)
export type OutboundMessage =
  | { kind: 'text'; body: string }
  | {
      kind: 'buttons';
      body: string;
      buttons: { id: string; title: string }[]; // <= 3, title <= 20 chars
      footer?: string;
    }
  | {
      kind: 'list';
      body: string;
      button: string;
      sections: {
        title?: string;
        rows: { id: string; title: string; description?: string }[];
      }[]; // <= 10 rows total
    }
  | { kind: 'document'; fileKey: string; filename: string; caption?: string }
  | { kind: 'audio'; fileKey: string; caption?: string }
  | { kind: 'image'; fileKey: string; caption?: string }
  | {
      kind: 'template';
      name: string;
      language: Lang;
      params: Record<string, string>;
      renderedText?: string;
      documentKey?: string;
    };

export type InboundContent =
  | { kind: 'text'; text: string }
  | { kind: 'button_reply'; id: string; title: string }
  | { kind: 'list_reply'; id: string; title: string }
  | { kind: 'image'; mediaId: string; mimeType: string; caption?: string; inlineBuffer?: Buffer }
  | { kind: 'document'; mediaId: string; mimeType: string; filename?: string; inlineBuffer?: Buffer }
  | { kind: 'audio'; mediaId: string; mimeType: string; durationSec?: number; inlineBuffer?: Buffer };

export interface NormalizedInboundMessage {
  waMessageId: string;
  phoneNumberId: string;
  fromPhone: string; // E.164 e.g. +919000044471
  timestamp: Date;
  content: InboundContent;
}

export interface SendMessageOptions {
  phoneNumberId: string;
  accessToken?: string;
  agencyId?: string;
}

export interface SendResult {
  waMessageId: string;
  status: 'sent' | 'queued';
}

export interface WhatsAppChannelAdapter {
  readonly providerName: 'simulator' | 'cloud_api' | 'gupshup';
  send(toPhone: string, message: OutboundMessage, opts: SendMessageOptions): Promise<SendResult>;
  downloadMedia(mediaId: string, opts: SendMessageOptions): Promise<{ buffer: Buffer; mimeType: string }>;
  verifyWebhookSignature?(rawBody: Buffer, signatureHeader: string | undefined, appSecret: string): boolean;
  parseWebhook?(payload: unknown): NormalizedInboundMessage[];
}

// ---------------------------------------------------------------------------
// WhatsApp Cloud API Payload Mapper & HMAC Verifier (SPEC 7.1 & 12.8)
// ---------------------------------------------------------------------------

export function verifyMetaWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const provided = signatureHeader.slice('sha256='.length);
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function mapOutboundToCloudApiPayload(toPhone: string, msg: OutboundMessage): Record<string, unknown> {
  const to = toPhone.replace(/^\+/, '');
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };

  switch (msg.kind) {
    case 'text':
      return { ...base, type: 'text', text: { body: msg.body } };
    case 'buttons':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: msg.body },
          ...(msg.footer ? { footer: { text: msg.footer } } : {}),
          action: {
            buttons: msg.buttons.slice(0, 3).map((b) => ({
              type: 'reply',
              reply: { id: b.id, title: b.title.slice(0, 20) },
            })),
          },
        },
      };
    case 'list':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: msg.body },
          action: {
            button: msg.button.slice(0, 20),
            sections: msg.sections.map((s) => ({
              ...(s.title ? { title: s.title } : {}),
              rows: s.rows.map((r) => ({
                id: r.id,
                title: r.title.slice(0, 24),
                ...(r.description ? { description: r.description.slice(0, 72) } : {}),
              })),
            })),
          },
        },
      };
    case 'document':
      return {
        ...base,
        type: 'document',
        document: { link: msg.fileKey, filename: msg.filename, ...(msg.caption ? { caption: msg.caption } : {}) },
      };
    case 'audio':
      return { ...base, type: 'audio', audio: { link: msg.fileKey } };
    case 'image':
      return {
        ...base,
        type: 'image',
        image: { link: msg.fileKey, ...(msg.caption ? { caption: msg.caption } : {}) },
      };
    case 'template':
      return {
        ...base,
        type: 'template',
        template: {
          name: msg.name,
          language: { code: msg.language },
          components: [
            {
              type: 'body',
              parameters: Object.values(msg.params).map((text) => ({ type: 'text', text })),
            },
          ],
        },
      };
  }
}

export class MetaCloudApiAdapter implements WhatsAppChannelAdapter {
  readonly providerName = 'cloud_api' as const;
  private readonly graphVersion: string;

  constructor(graphVersion = process.env.WA_GRAPH_VERSION ?? 'v21.0') {
    this.graphVersion = graphVersion;
  }

  async send(toPhone: string, message: OutboundMessage, opts: SendMessageOptions): Promise<SendResult> {
    if (!opts.accessToken) {
      throw new Error('WhatsApp Cloud API accessToken is required.');
    }
    const payload = mapOutboundToCloudApiPayload(toPhone, message);
    const url = `https://graph.facebook.com/${this.graphVersion}/${opts.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Meta Cloud API send failed: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { messages?: { id: string }[] };
    return {
      waMessageId: json.messages?.[0]?.id ?? `wamid_${crypto.randomUUID()}`,
      status: 'sent',
    };
  }

  async downloadMedia(mediaId: string, opts: SendMessageOptions): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!opts.accessToken) throw new Error('WhatsApp Cloud API accessToken is required.');
    const metaRes = await fetch(`https://graph.facebook.com/${this.graphVersion}/${mediaId}`, {
      headers: { Authorization: `Bearer ${opts.accessToken}` },
    });
    if (!metaRes.ok) throw new Error(`Media metadata fetch failed: HTTP ${metaRes.status}`);
    const meta = (await metaRes.json()) as { url: string; mime_type: string };
    const binRes = await fetch(meta.url, {
      headers: { Authorization: `Bearer ${opts.accessToken}` },
    });
    if (!binRes.ok) throw new Error(`Media binary fetch failed: HTTP ${binRes.status}`);
    return {
      buffer: Buffer.from(await binRes.arrayBuffer()),
      mimeType: meta.mime_type,
    };
  }

  verifyWebhookSignature = verifyMetaWebhookSignature;

  parseWebhook(payload: unknown): NormalizedInboundMessage[] {
    const out: NormalizedInboundMessage[] = [];
    const root = payload as { entry?: Array<{ changes?: Array<{ value?: Record<string, unknown> }> }> };
    for (const entry of root?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value as
          | {
              metadata?: { phone_number_id?: string };
              messages?: Array<Record<string, unknown>>;
            }
          | undefined;
        const phoneNumberId = value?.metadata?.phone_number_id;
        if (!phoneNumberId) continue;

        for (const m of value?.messages ?? []) {
          const id = String(m.id ?? '');
          const from = `+${String(m.from ?? '').replace(/^\+/, '')}`;
          const ts = m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date();
          const type = String(m.type ?? '');

          let content: InboundContent | null = null;
          if (type === 'text') {
            content = { kind: 'text', text: String((m.text as { body?: string })?.body ?? '') };
          } else if (type === 'interactive') {
            const inter = m.interactive as Record<string, unknown>;
            if (inter?.type === 'button_reply') {
              const br = inter.button_reply as { id: string; title: string };
              content = { kind: 'button_reply', id: br.id, title: br.title };
            } else if (inter?.type === 'list_reply') {
              const lr = inter.list_reply as { id: string; title: string };
              content = { kind: 'list_reply', id: lr.id, title: lr.title };
            }
          } else if (type === 'image') {
            const img = m.image as { id: string; mime_type?: string; caption?: string };
            content = { kind: 'image', mediaId: img.id, mimeType: img.mime_type ?? 'image/jpeg', caption: img.caption };
          } else if (type === 'document') {
            const doc = m.document as { id: string; mime_type?: string; filename?: string };
            content = {
              kind: 'document',
              mediaId: doc.id,
              mimeType: doc.mime_type ?? 'application/pdf',
              filename: doc.filename,
            };
          } else if (type === 'audio') {
            const aud = m.audio as { id: string; mime_type?: string };
            content = { kind: 'audio', mediaId: aud.id, mimeType: aud.mime_type ?? 'audio/ogg' };
          }

          if (content) {
            out.push({ waMessageId: id, phoneNumberId, fromPhone: from, timestamp: ts, content });
          }
        }
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// In-Memory Simulator Channel Adapter (SPEC Section 12.9)
// ---------------------------------------------------------------------------

export interface SimulatedMessageEvent {
  id: string;
  phoneNumberId: string;
  phone: string;
  direction: 'inbound' | 'outbound';
  timestamp: string;
  outbound?: OutboundMessage;
  inbound?: Omit<InboundContent, 'inlineBuffer'>;
}

export type SimulatorListener = (event: SimulatedMessageEvent) => void;

export class SimulatorChannelAdapter implements WhatsAppChannelAdapter {
  readonly providerName = 'simulator' as const;
  private readonly history = new Map<string, SimulatedMessageEvent[]>();
  private readonly listeners = new Set<SimulatorListener>();
  private readonly ephemeralMedia = new Map<string, { buffer: Buffer; mimeType: string }>();
  private clockOffsetMs = 0;

  now(): Date {
    return new Date(Date.now() + this.clockOffsetMs);
  }

  advanceClockHours(hours: number): Date {
    this.clockOffsetMs += hours * 60 * 60 * 1000;
    return this.now();
  }

  resetClock(): void {
    this.clockOffsetMs = 0;
  }

  subscribe(listener: SimulatorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private key(phoneNumberId: string, phone: string): string {
    return `${phoneNumberId}::${phone}`;
  }

  private emit(ev: SimulatedMessageEvent): void {
    const k = this.key(ev.phoneNumberId, ev.phone);
    const list = this.history.get(k) ?? [];
    list.push(ev);
    this.history.set(k, list);
    for (const l of this.listeners) {
      l(ev);
    }
  }

  recordInbound(msg: NormalizedInboundMessage): SimulatedMessageEvent {
    // Never retain Aadhaar image binary in simulator history — store only metadata in the event
    const { content } = msg;
    let safeInbound: Omit<InboundContent, 'inlineBuffer'>;
    if (content.kind === 'image' || content.kind === 'document' || content.kind === 'audio') {
      const { inlineBuffer, ...rest } = content;
      if (inlineBuffer) {
        // Ephemeral one-shot download slot, deleted immediately on downloadMedia()
        this.ephemeralMedia.set(content.mediaId, {
          buffer: inlineBuffer,
          mimeType: content.mimeType,
        });
      }
      safeInbound = rest;
    } else {
      safeInbound = content;
    }

    const ev: SimulatedMessageEvent = {
      id: msg.waMessageId,
      phoneNumberId: msg.phoneNumberId,
      phone: msg.fromPhone,
      direction: 'inbound',
      timestamp: msg.timestamp.toISOString(),
      inbound: safeInbound,
    };
    this.emit(ev);
    return ev;
  }

  async send(toPhone: string, message: OutboundMessage, opts: SendMessageOptions): Promise<SendResult> {
    const waMessageId = `sim_out_${crypto.randomUUID()}`;
    this.emit({
      id: waMessageId,
      phoneNumberId: opts.phoneNumberId,
      phone: toPhone,
      direction: 'outbound',
      timestamp: this.now().toISOString(),
      outbound: message,
    });
    return { waMessageId, status: 'sent' };
  }

  async downloadMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const entry = this.ephemeralMedia.get(mediaId);
    if (!entry) {
      throw new Error(`Simulator media ${mediaId} not found or already consumed.`);
    }
    // Consume once so sensitive uploads (like Aadhaar photos) are never retained in memory
    this.ephemeralMedia.delete(mediaId);
    return entry;
  }

  getThread(phoneNumberId: string, phone: string): SimulatedMessageEvent[] {
    return [...(this.history.get(this.key(phoneNumberId, phone)) ?? [])];
  }

  listPhones(phoneNumberId?: string): string[] {
    const phones = new Set<string>();
    for (const k of this.history.keys()) {
      const [pid, phone] = k.split('::');
      if (!phoneNumberId || pid === phoneNumberId) {
        if (phone) phones.add(phone);
      }
    }
    return [...phones];
  }
}

// ---------------------------------------------------------------------------
// Gupshup WhatsApp BSP Fallback Adapter (Decision D12)
// ---------------------------------------------------------------------------
export class GupshupWhatsAppAdapter implements WhatsAppChannelAdapter {
  readonly providerName = 'gupshup' as const;
  private readonly appName: string;
  private readonly sourceNumber: string;
  private readonly fetchFn: typeof fetch;

  constructor(cfg: { appName: string; sourceNumber: string; fetchFn?: typeof fetch }) {
    this.appName = cfg.appName;
    this.sourceNumber = cfg.sourceNumber.replace(/^\+/, '');
    this.fetchFn = cfg.fetchFn ?? fetch;
  }

  async send(toPhone: string, message: OutboundMessage, opts: SendMessageOptions): Promise<SendResult> {
    if (!opts.accessToken) throw new Error('Gupshup API key (accessToken) is required.');
    const destination = toPhone.replace(/^\+/, '');
    let gsMessage: Record<string, unknown>;
    if (message.kind === 'text') {
      gsMessage = { type: 'text', text: message.body };
    } else if (message.kind === 'buttons') {
      gsMessage = {
        type: 'quick_reply',
        content: { type: 'text', text: message.body },
        options: message.buttons.slice(0, 3).map((b) => ({ type: 'text', title: b.title.slice(0, 20), postbackText: b.id })),
      };
    } else if (message.kind === 'list') {
      gsMessage = {
        type: 'list',
        title: message.button.slice(0, 20),
        body: message.body,
        globalButtons: [{ type: 'text', title: message.button.slice(0, 20) }],
        items: message.sections.map((s) => ({
          title: s.title ?? 'Options',
          options: s.rows.map((r) => ({ type: 'text', title: r.title.slice(0, 24), postbackText: r.id, description: r.description })),
        })),
      };
    } else if (message.kind === 'document') {
      gsMessage = { type: 'file', url: message.fileKey, filename: message.filename, caption: message.caption };
    } else if (message.kind === 'audio') {
      gsMessage = { type: 'audio', url: message.fileKey };
    } else if (message.kind === 'image') {
      gsMessage = { type: 'image', originalUrl: message.fileKey, caption: message.caption };
    } else {
      gsMessage = { type: 'text', text: message.renderedText ?? `${message.name}: ${Object.values(message.params).join(' · ')}` };
    }

    const body = new URLSearchParams({
      channel: 'whatsapp',
      source: this.sourceNumber,
      destination,
      'src.name': this.appName,
      message: JSON.stringify(gsMessage),
    });

    const res = await this.fetchFn('https://api.gupshup.io/wa/api/v1/msg', {
      method: 'POST',
      headers: {
        apikey: opts.accessToken,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(`Gupshup send failed: HTTP ${res.status}`);
    const json = (await res.json()) as { messageId?: string };
    return { waMessageId: json.messageId ?? `gs_${crypto.randomUUID()}`, status: 'sent' };
  }

  async downloadMedia(mediaUrl: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const res = await this.fetchFn(mediaUrl);
    if (!res.ok) throw new Error(`Gupshup media fetch failed: HTTP ${res.status}`);
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mimeType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  parseWebhook(payload: unknown): NormalizedInboundMessage[] {
    const root = payload as {
      type?: string;
      app?: string;
      timestamp?: number;
      payload?: {
        id?: string;
        source?: string;
        type?: string;
        payload?: Record<string, unknown>;
      };
    };
    if (root?.type !== 'message' || !root.payload?.source) return [];
    const p = root.payload;
    const fromPhone = `+${String(p.source).replace(/^\+/, '')}`;
    const waMessageId = String(p.id ?? `gs_in_${crypto.randomUUID()}`);
    const ts = root.timestamp ? new Date(root.timestamp) : new Date();
    const inner = p.payload ?? {};
    let content: InboundContent | null = null;
    if (p.type === 'text') {
      content = { kind: 'text', text: String(inner.text ?? '') };
    } else if (p.type === 'button_reply') {
      content = { kind: 'button_reply', id: String(inner.postbackText ?? inner.id ?? ''), title: String(inner.title ?? '') };
    } else if (p.type === 'list_reply') {
      content = { kind: 'list_reply', id: String(inner.postbackText ?? inner.id ?? ''), title: String(inner.title ?? '') };
    } else if (p.type === 'image') {
      content = { kind: 'image', mediaId: String(inner.url ?? ''), mimeType: String(inner.contentType ?? 'image/jpeg') };
    } else if (p.type === 'file') {
      content = { kind: 'document', mediaId: String(inner.url ?? ''), mimeType: String(inner.contentType ?? 'application/pdf'), filename: inner.name ? String(inner.name) : undefined };
    } else if (p.type === 'audio') {
      content = { kind: 'audio', mediaId: String(inner.url ?? ''), mimeType: String(inner.contentType ?? 'audio/ogg') };
    }
    if (!content) return [];
    return [{ waMessageId, phoneNumberId: root.app ?? this.appName, fromPhone, timestamp: ts, content }];
  }
}

