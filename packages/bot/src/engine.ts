import { decodeAadhaarQrImage } from '@saathi/aadhaar';
import type { InboundContent, Lang, OutboundMessage } from '@saathi/channels';
import { t } from './i18n.js';

export interface BotSessionState {
  agencyId: string;
  agencyName: string;
  workerPhone: string;
  lang: Lang;
  replyMode?: 'voice' | 'text';
  step: string;
  stepData: Record<string, unknown>;
}

export interface JoinCodeResolution {
  clientId: string;
  clientName: string;
  location: string;
  recruiterId: string;
  recruiterName: string;
  requiredDocs: string[];
}

export interface BotEngineContext {
  resolveJoinCode: (agencyId: string, code: string) => Promise<JoinCodeResolution | null>;
  downloadMedia?: (mediaId: string) => Promise<{ buffer: Buffer; mimeType: string }>;
  uidaiCertPem?: string;
}

export interface BotTurnResult {
  nextState: BotSessionState;
  outbound: OutboundMessage[];
  domainEvents: Array<{ type: string; payload?: Record<string, unknown> }>;
}

function makeMenuMessage(lang: Lang): OutboundMessage {
  return {
    kind: 'list',
    body: t(lang, 'menu_prompt'),
    button: t(lang, 'menu_button'),
    sections: [
      {
        rows: [
          { id: 'menu:continue', title: t(lang, 'menu_continue') },
          { id: 'menu:change', title: t(lang, 'menu_change') },
          { id: 'menu:payslip', title: t(lang, 'menu_payslip') },
          { id: 'menu:talk', title: t(lang, 'menu_talk') },
          { id: 'menu:withdraw', title: t(lang, 'menu_withdraw') },
        ],
      },
    ],
  };
}

function makeLanguageListMessage(agencyName: string, lang: Lang): OutboundMessage {
  return {
    kind: 'list',
    body: t(lang, 'welcome_choose_lang', { agencyName }),
    button: t(lang, 'lang_button'),
    sections: [
      {
        rows: [
          { id: 'lang:hi', title: 'हिंदी' },
          { id: 'lang:or', title: 'ଓଡ଼ିଆ' },
          { id: 'lang:bn', title: 'বাংলা' },
          { id: 'lang:en', title: 'English' },
        ],
      },
    ],
  };
}

/**
 * Channel-neutral conversation engine turn handler (SPEC Section 12.2).
 * Used identically by both the WhatsApp Cloud API webhook and the WhatsApp Simulator.
 */
export async function handleBotTurn(
  state: BotSessionState,
  input: InboundContent,
  ctx: BotEngineContext,
): Promise<BotTurnResult> {
  const domainEvents: BotTurnResult['domainEvents'] = [];

  // Global menu trigger
  if (input.kind === 'text' && /^(menu|मेनू|help|मदद)$/i.test(input.text.trim())) {
    return {
      nextState: state,
      outbound: [makeMenuMessage(state.lang)],
      domainEvents,
    };
  }

  // JOIN <PREFIX>-<SHORTCODE> self-start trigger (SPEC S05, US-201)
  if (input.kind === 'text') {
    const joinMatch = input.text.trim().match(/^JOIN\s+([A-Z0-9]+-[A-Z0-9]+)$/i);
    if (joinMatch && joinMatch[1]) {
      const code = joinMatch[1].toUpperCase();
      const resolved = await ctx.resolveJoinCode(state.agencyId, code);
      if (!resolved) {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: t(state.lang, 'unknown_join_code') }],
          domainEvents,
        };
      }
      const nextState: BotSessionState = {
        ...state,
        step: 'choose_language',
        stepData: { ...state.stepData, join: resolved, joinCode: code },
      };
      domainEvents.push({ type: 'RECORD_SELF_STARTED', payload: { clientId: resolved.clientId, recruiterId: resolved.recruiterId } });
      return {
        nextState,
        outbound: [makeLanguageListMessage(state.agencyName, state.lang)],
        domainEvents,
      };
    }
  }

  switch (state.step) {
    case 'choose_language': {
      let chosen: Lang | null = null;
      if (input.kind === 'list_reply' && input.id.startsWith('lang:')) {
        chosen = input.id.slice(5) as Lang;
      } else if (input.kind === 'text') {
        const txt = input.text.trim().toLowerCase();
        if (txt === 'हिंदी' || txt === 'hindi' || txt === 'hi') chosen = 'hi';
        else if (txt === 'ଓଡ଼ିଆ' || txt === 'odia' || txt === 'or') chosen = 'or';
        else if (txt === 'বাংলা' || txt === 'bengali' || txt === 'bn') chosen = 'bn';
        else if (txt === 'english' || txt === 'en') chosen = 'en';
      }
      if (!chosen) {
        return {
          nextState: state,
          outbound: [makeLanguageListMessage(state.agencyName, state.lang)],
          domainEvents,
        };
      }
      const nextState: BotSessionState = { ...state, lang: chosen, step: 'choose_mode' };
      return {
        nextState,
        outbound: [
          {
            kind: 'buttons',
            body: t(chosen, 'choose_mode'),
            buttons: [
              { id: 'mode:voice', title: t(chosen, 'mode_voice') },
              { id: 'mode:text', title: t(chosen, 'mode_text') },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'choose_mode': {
      let mode: 'voice' | 'text' | null = null;
      if (input.kind === 'button_reply') {
        if (input.id === 'mode:voice') mode = 'voice';
        if (input.id === 'mode:text') mode = 'text';
      }
      if (!mode) {
        return {
          nextState: state,
          outbound: [
            {
              kind: 'buttons',
              body: t(state.lang, 'choose_mode'),
              buttons: [
                { id: 'mode:voice', title: t(state.lang, 'mode_voice') },
                { id: 'mode:text', title: t(state.lang, 'mode_text') },
              ],
            },
          ],
          domainEvents,
        };
      }
      const join = state.stepData.join as JoinCodeResolution | undefined;
      const nextState: BotSessionState = { ...state, replyMode: mode, step: 'confirm_client' };
      return {
        nextState,
        outbound: [
          {
            kind: 'buttons',
            body: t(state.lang, 'confirm_client', {
              clientName: join?.clientName ?? 'Apex Auto Parts',
              location: join?.location ?? 'Chakan',
              recruiterName: join?.recruiterName ?? 'Manoj Sharma',
            }),
            buttons: [
              { id: 'client:yes', title: t(state.lang, 'btn_yes_correct') },
              { id: 'client:no', title: t(state.lang, 'btn_no') },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'confirm_client': {
      if (input.kind === 'button_reply' && input.id === 'client:no') {
        domainEvents.push({ type: 'CONSENT_DECLINED', payload: { reason: 'wrong_client' } });
        return {
          nextState: { ...state, step: 'idle' },
          outbound: [{ kind: 'text', body: t(state.lang, 'consent_declined') }],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'client:yes') {
        const join = state.stepData.join as JoinCodeResolution | undefined;
        return {
          nextState: { ...state, step: 'consent' },
          outbound: [
            {
              kind: 'buttons',
              body: t(state.lang, 'consent_body', {
                agencyName: state.agencyName,
                clientName: join?.clientName ?? 'Apex Auto Parts',
              }),
              buttons: [
                { id: 'consent:agree', title: t(state.lang, 'btn_agree') },
                { id: 'consent:no', title: t(state.lang, 'btn_no') },
                { id: 'consent:more', title: t(state.lang, 'btn_more_info') },
              ],
            },
          ],
          domainEvents,
        };
      }
      return {
        nextState: state,
        outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }],
        domainEvents,
      };
    }

    case 'consent': {
      if (input.kind === 'button_reply' && input.id === 'consent:more') {
        return {
          nextState: state,
          outbound: [
            {
              kind: 'buttons',
              body: t(state.lang, 'consent_more_info'),
              buttons: [
                { id: 'consent:agree', title: t(state.lang, 'btn_agree') },
                { id: 'consent:no', title: t(state.lang, 'btn_no') },
              ],
            },
          ],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'consent:no') {
        domainEvents.push({ type: 'CONSENT_DECLINED' });
        return {
          nextState: { ...state, step: 'idle' },
          outbound: [{ kind: 'text', body: t(state.lang, 'consent_declined') }],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'consent:agree') {
        const join = state.stepData.join as JoinCodeResolution | undefined;
        const docs = join?.requiredDocs ?? ['1️⃣ आधार', '2️⃣ PAN', '3️⃣ 10वीं मार्कशीट', '4️⃣ बैंक खाता'];
        domainEvents.push({ type: 'CONSENT_GIVEN' });
        return {
          nextState: { ...state, step: 'doc:aadhaar_photo', stepData: { ...state.stepData, aadhaarAttempts: 0 } },
          outbound: [
            {
              kind: 'text',
              body: t(state.lang, 'doc_intro', {
                clientName: join?.clientName ?? 'Apex Auto Parts',
                count: docs.length,
                list: docs.join(' '),
              }),
            },
          ],
          domainEvents,
        };
      }
      return {
        nextState: state,
        outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }],
        domainEvents,
      };
    }

    case 'doc:aadhaar_photo': {
      if (input.kind !== 'image') {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: t(state.lang, 'aadhaar_retry') }],
          domainEvents,
        };
      }

      const attempts = Number(state.stepData.aadhaarAttempts ?? 0) + 1;
      let imgBuf: Buffer | null = null;
      try {
        if (input.inlineBuffer) {
          imgBuf = input.inlineBuffer;
        } else if (ctx.downloadMedia) {
          const downloaded = await ctx.downloadMedia(input.mediaId);
          imgBuf = downloaded.buffer;
        }
        const decoded = imgBuf
          ? await decodeAadhaarQrImage(imgBuf, { uidaiCertPem: ctx.uidaiCertPem })
          : { ok: false as const, method: 'qr' as const, signatureValid: false };

        if (decoded.ok && decoded.fields) {
          return {
            nextState: {
              ...state,
              step: 'doc:aadhaar_confirm',
              stepData: { ...state.stepData, aadhaarDraft: decoded.fields },
            },
            outbound: [
              {
                kind: 'buttons',
                body: t(state.lang, 'aadhaar_readback', {
                  name: decoded.fields.name,
                  dob: decoded.fields.dob,
                  gender: decoded.fields.gender,
                  address: decoded.fields.address.formatted,
                  last4: decoded.fields.aadhaarLast4,
                }),
                buttons: [
                  { id: 'aadhaar:ok', title: t(state.lang, 'btn_confirm_ok') },
                  { id: 'aadhaar:fix', title: t(state.lang, 'btn_something_wrong') },
                ],
                footer: t(state.lang, 'aadhaar_privacy_note'),
              },
            ],
            domainEvents,
          };
        }
      } finally {
        // Immediately zero Aadhaar image buffer in memory (SPEC Section 9.3, 12.5, 17)
        if (imgBuf) imgBuf.fill(0);
      }

      // Rule 10.2.7: 2 failed QR reads -> e-Aadhaar PDF fallback
      if (attempts >= 2) {
        return {
          nextState: { ...state, step: 'doc:eaadhaar_pdf', stepData: { ...state.stepData, aadhaarAttempts: attempts } },
          outbound: [{ kind: 'text', body: t(state.lang, 'aadhaar_pdf_fallback') }],
          domainEvents,
        };
      }
      return {
        nextState: { ...state, stepData: { ...state.stepData, aadhaarAttempts: attempts } },
        outbound: [{ kind: 'text', body: t(state.lang, 'aadhaar_retry') }],
        domainEvents,
      };
    }

    case 'doc:aadhaar_confirm': {
      if (input.kind === 'button_reply' && input.id === 'aadhaar:ok') {
        domainEvents.push({ type: 'AADHAAR_CONFIRMED', payload: { fields: state.stepData.aadhaarDraft } });
        return {
          nextState: { ...state, step: 'doc:pan_photo' },
          outbound: [{ kind: 'text', body: t(state.lang, 'doc_next_pan') }],
          domainEvents,
        };
      }
      return {
        nextState: state,
        outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }],
        domainEvents,
      };
    }

    default: {
      return {
        nextState: state,
        outbound: [makeMenuMessage(state.lang)],
        domainEvents,
      };
    }
  }
}
