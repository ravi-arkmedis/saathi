import { decodeAadhaarQrImage, decodeEAadhaarPdf, isValidEAadhaarPasswordFormat } from '@saathi/aadhaar';
import type { InboundContent, Lang, OutboundMessage } from '@saathi/channels';
import {
  BANK_NAME_MATCH_PASS_THRESHOLD,
  isValidEsicNumber,
  isValidPan,
  maskAccountNumber,
  maskPan,
  parseBankDetailsMessage,
  scoreNameMatch,
} from '@saathi/core';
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
  requiredDocTypes?: string[];
}

export interface ClientFormStepInfo {
  formTemplateId: string;
  formVersion: number;
  formName: string;
  method: 'otp' | 'drawn_signature' | 'aadhaar_esign';
}

export interface BotEngineContext {
  resolveJoinCode: (agencyId: string, code: string) => Promise<JoinCodeResolution | null>;
  verifyAssistOtp?: (
    phone: string,
    code: string,
  ) => Promise<{
    matched: boolean;
    locked?: boolean;
    recordId?: string;
    join?: JoinCodeResolution;
  }>;
  downloadMedia?: (mediaId: string) => Promise<{ buffer: Buffer; mimeType: string }>;
  uidaiCertPem?: string;
  ocrPan?: (image: Buffer, filename?: string) => Promise<{ readable: boolean; name?: string; pan?: string; dob?: string }>;
  ocrMarksheet?: (image: Buffer, filename?: string) => Promise<{ readable: boolean; board?: string; name?: string }>;
  transcribeAudio?: (audio: Buffer, lang: Lang, stepHint: string) => Promise<{ text: string; confidence: number }>;
  lookupIfsc?: (ifsc: string) => Promise<{ bank: string; branch: string } | null>;
  pennyDrop?: (req: {
    accountNumber: string;
    ifsc: string;
    expectedName?: string;
  }) => Promise<{ status: 'success' | 'invalid' | 'pending'; holderName?: string; ref: string }>;
  getClientForms?: (clientId: string) => Promise<ClientFormStepInfo[]>;
  issueFormOtp?: (form: ClientFormStepInfo) => Promise<{ code: string }>;
  verifyFormOtp?: (formTemplateId: string, code: string) => Promise<boolean>;
  issueSigningLink?: (form: ClientFormStepInfo) => Promise<{ url: string; formAcceptanceId: string }>;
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
        title: lang === 'en' ? 'Onboarding & Pay' : 'जॉइनिंग और वेतन',
        rows: [
          { id: 'menu:continue', title: t(lang, 'menu_continue') },
          { id: 'menu:change', title: t(lang, 'menu_change') },
          { id: 'menu:payslip', title: t(lang, 'menu_payslip') },
          { id: 'menu:talk', title: t(lang, 'menu_talk') },
          { id: 'menu:withdraw', title: t(lang, 'menu_withdraw') },
        ],
      },
      {
        title: lang === 'en' ? 'Workforce Services' : 'काम और सहायता',
        rows: [
          { id: 'menu:attendance', title: lang === 'en' ? 'Mark attendance' : 'हाज़िरी लगाएँ' },
          { id: 'menu:leave', title: lang === 'en' ? 'Apply for leave' : 'छुट्टी के लिए आवेदन' },
          { id: 'menu:grievance', title: lang === 'en' ? 'Grievance / POSH' : 'शिकायत / POSH' },
          { id: 'menu:pf_esic', title: lang === 'en' ? 'PF / ESIC status' : 'PF / ESIC स्थिति' },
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

async function resolveTextOrVoice(
  input: InboundContent,
  lang: Lang,
  step: string,
  ctx: BotEngineContext,
): Promise<string | null> {
  if (input.kind === 'text') return input.text.trim();
  if (input.kind === 'audio' && ctx.transcribeAudio) {
    let buf: Buffer | null = null;
    if (input.inlineBuffer) buf = input.inlineBuffer;
    else if (ctx.downloadMedia) {
      const dl = await ctx.downloadMedia(input.mediaId);
      buf = dl.buffer;
    }
    if (buf) {
      const stt = await ctx.transcribeAudio(buf, lang, step);
      return stt.text.trim();
    }
  }
  return null;
}

function parseYearAndPercent(text: string): { year: number; percent: number } | null {
  const yearMatch = text.match(/\b(19[7-9]\d|20[0-3]\d)\b/);
  const pctMatch = text.match(/\b(100|[3-9]\d(?:\.\d)?)\s*%?/);
  if (!yearMatch?.[1] || !pctMatch?.[1]) return null;
  const year = Number(yearMatch[1]);
  const percent = Number(pctMatch[1]);
  if (year < 1970 || year > new Date().getFullYear() || percent < 33 || percent > 100) return null;
  return { year, percent };
}

function buildFormPrompt(
  forms: ClientFormStepInfo[],
  index: number,
  state: BotSessionState,
  ctx: BotEngineContext,
): Promise<{ nextState: BotSessionState; outbound: OutboundMessage[]; domainEvents: BotTurnResult['domainEvents'] }> {
  return (async () => {
    const form = forms[index];
    if (!form) {
      return {
        nextState: { ...state, step: 'wait:approval' },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? '✓ All joining forms accepted! OM team is now reviewing your record for approval.'
                : '✓ सभी जॉइनिंग फ़ॉर्म स्वीकार हो गए! अब OM की टीम आपके रिकॉर्ड की स्वीकृति के लिए जांच रही है।',
          },
        ],
        domainEvents: [{ type: 'ALL_FORMS_ACCEPTED' }],
      };
    }

    if (form.method === 'drawn_signature') {
      const issued = ctx.issueSigningLink
        ? await ctx.issueSigningLink(form)
        : { url: `https://sign.saathi.example/s/demo-${form.formTemplateId}`, formAcceptanceId: 'demo' };
      return {
        nextState: {
          ...state,
          step: 'form:drawn_sign',
          stepData: { ...state.stepData, formIndex: index, activeForm: form, signingUrl: issued.url },
        },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? `✍️ Form ${index + 1}/${forms.length}: ${form.formName}\nOpen this secure link and sign with your finger:\n${issued.url}`
                : `✍️ फ़ॉर्म ${index + 1}/${forms.length}: ${form.formName}\nनीचे दिए लिंक को खोलकर उंगली से साइन करें:\n${issued.url}`,
          },
        ],
        domainEvents: [{ type: 'FORM_SENT', payload: { formTemplateId: form.formTemplateId, method: 'drawn_signature' } }],
      };
    }

    // Default: OTP acceptance (US-402)
    const otp = ctx.issueFormOtp ? await ctx.issueFormOtp(form) : { code: '552190' };
    const spaced = `${otp.code.slice(0, 3)} ${otp.code.slice(3)}`;
    return {
      nextState: {
        ...state,
        step: 'form:otp_accept',
        stepData: {
          ...state.stepData,
          formIndex: index,
          activeForm: form,
          expectedFormOtp: otp.code,
        },
      },
      outbound: [
        {
          kind: 'text',
          body:
            state.lang === 'en'
              ? `📄 Form ${index + 1}/${forms.length}: ${form.formName}\nReply with this code to accept: ${spaced}`
              : `📄 फ़ॉर्म ${index + 1}/${forms.length}: ${form.formName}\nस्वीकार करने के लिए यही कोड यहाँ भेजें: ${spaced}`,
        },
      ],
      domainEvents: [{ type: 'FORM_SENT', payload: { formTemplateId: form.formTemplateId, method: 'otp' } }],
    };
  })();
}

function advanceAfterBank(
  state: BotSessionState,
  ctx: BotEngineContext,
  extraEvents: BotTurnResult['domainEvents'] = [],
): Promise<BotTurnResult> {
  return (async () => {
    const join = state.stepData.join as JoinCodeResolution | undefined;
    const openCases = Number(state.stepData.openReviewCaseCount ?? 0);
    if (openCases > 0) {
      return {
        nextState: { ...state, step: 'wait:review' },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? '✓ All items received. Our HR team is checking one flagged item and will message you today.'
                : '✓ सभी दस्तावेज़ मिल गए। हमारी टीम एक जांच पूरी करके आज आपको संदेश भेजेगी।',
          },
        ],
        domainEvents: extraEvents,
      };
    }

    const forms =
      ctx.getClientForms && join?.clientId
        ? await ctx.getClientForms(join.clientId)
        : [
            { formTemplateId: 'tpl-1', formVersion: 1, formName: 'Appointment Letter', method: 'otp' as const },
            { formTemplateId: 'tpl-2', formVersion: 1, formName: 'PF Form 11', method: 'drawn_signature' as const },
          ];

    const started = await buildFormPrompt(
      forms,
      0,
      { ...state, stepData: { ...state.stepData, forms } },
      ctx,
    );
    return {
      nextState: started.nextState,
      outbound: started.outbound,
      domainEvents: [...extraEvents, { type: 'ALL_DOCS_VERIFIED' }, ...started.domainEvents],
    };
  })();
}

/**
 * Channel-neutral conversation engine handling the complete E2–E4 flow (SPEC Section 12).
 * Shared identically by the Meta WhatsApp Cloud API webhook and the WhatsApp Simulator.
 */
export async function handleBotTurn(
  state: BotSessionState,
  input: InboundContent,
  ctx: BotEngineContext,
): Promise<BotTurnResult> {
  const domainEvents: BotTurnResult['domainEvents'] = [];

  // Global menu trigger
  if (input.kind === 'text' && /^(menu|मेनू|help|मदद)$/i.test(input.text.trim())) {
    return { nextState: state, outbound: [makeMenuMessage(state.lang)], domainEvents };
  }

  // Worker Menu actions (US-703, US-704, US-601, US-901)
  if (input.kind === 'list_reply' && input.id.startsWith('menu:')) {
    if (input.id === 'menu:withdraw') {
      domainEvents.push({ type: 'CONSENT_WITHDRAWN' });
      return {
        nextState: { ...state, step: 'idle' },
        outbound: [{ kind: 'text', body: t(state.lang, 'consent_declined') }],
        domainEvents,
      };
    }
    if (input.id === 'menu:talk') {
      domainEvents.push({ type: 'QUERY_OPENED', payload: { topic: 'joining', text: 'Worker requested help from menu' } });
      return {
        nextState: state,
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? 'Our HR team has been notified and will reply to you here shortly.'
                : 'हमारी OM HR टीम को सूचना भेज दी गई है, वे यहीं आपसे संपर्क करेंगे।',
          },
        ],
        domainEvents,
      };
    }
    if (input.id === 'menu:change') {
      return {
        nextState: { ...state, step: 'change:pick' },
        outbound: [
          {
            kind: 'list',
            body: 'क्या बदलना है? चुनें 👇 (नाम और जन्म तिथि आधार से जुड़ी हैं, इन्हें यहाँ नहीं बदला जा सकता)',
            button: 'चुनें',
            sections: [
              {
                rows: [
                  { id: 'cr:bank', title: 'बैंक खाता' },
                  { id: 'cr:mobile', title: 'मोबाइल नंबर' },
                  { id: 'cr:address', title: 'पता' },
                  { id: 'cr:nominee', title: 'नॉमिनी' },
                ],
              },
            ],
          },
        ],
        domainEvents,
      };
    }
    if (input.id === 'menu:attendance') {
      return {
        nextState: { ...state, step: 'p2:attendance' },
        outbound: [
          {
            kind: 'buttons',
            body: state.lang === 'en' ? 'Mark today’s attendance:' : 'आज की हाज़िरी चुनें:',
            buttons: [
              { id: 'att:checkin:general', title: state.lang === 'en' ? 'Check-in (General)' : 'इन (जनरल शिफ़्ट)' },
              { id: 'att:checkin:morning', title: state.lang === 'en' ? 'Check-in (Morning)' : 'इन (सुबह शिफ़्ट)' },
              { id: 'att:checkout', title: state.lang === 'en' ? 'Check-out' : 'आउट (शिफ़्ट समाप्त)' },
            ],
          },
        ],
        domainEvents,
      };
    }
    if (input.id === 'menu:leave') {
      return {
        nextState: { ...state, step: 'p2:leave_type' },
        outbound: [
          {
            kind: 'buttons',
            body: state.lang === 'en' ? 'Select leave type:' : 'किस तरह की छुट्टी चाहिए?',
            buttons: [
              { id: 'leave:casual', title: state.lang === 'en' ? 'Casual' : 'सामान्य छुट्टी' },
              { id: 'leave:sick', title: state.lang === 'en' ? 'Sick' : 'बीमारी की छुट्टी' },
              { id: 'leave:emergency', title: state.lang === 'en' ? 'Emergency' : 'आपातकालीन' },
            ],
          },
        ],
        domainEvents,
      };
    }
    if (input.id === 'menu:grievance') {
      return {
        nextState: { ...state, step: 'p2:grievance_cat' },
        outbound: [
          {
            kind: 'buttons',
            body:
              state.lang === 'en'
                ? 'Confidential Grievance / POSH report — select category:'
                : 'गोपनीय शिकायत / POSH रिपोर्ट — विषय चुनें:',
            buttons: [
              { id: 'grv:wage', title: state.lang === 'en' ? 'Wage / Salary' : 'वेतन / सैलरी' },
              { id: 'grv:safety', title: state.lang === 'en' ? 'Workplace Safety' : 'सुरक्षा (Safety)' },
              { id: 'grv:harassment_posh', title: 'POSH / Harassment' },
            ],
          },
        ],
        domainEvents,
      };
    }
    if (input.id === 'menu:pf_esic') {
      domainEvents.push({ type: 'PF_ESIC_STATUS_REQUESTED' });
      return { nextState: state, outbound: [], domainEvents };
    }
  }

  // Phase 2 global interactive replies (Check-in survey rating & Safety Quiz)
  if (input.kind === 'button_reply' && input.id.startsWith('checkin:')) {
    const [, ratingStr, surveyId] = input.id.split(':');
    const rating = Number(ratingStr ?? 5);
    domainEvents.push({ type: 'CHECKIN_COMPLETED', payload: { surveyId, rating } });
    return {
      nextState: state,
      outbound: [
        {
          kind: 'text',
          body:
            rating <= 2
              ? 'आपकी प्रतिक्रिया दर्ज हो गई है। हमारी HR टीम आज ही आपसे बात करेगी 🙏'
              : `धन्यवाद! आपकी रेटिंग (${rating}/5) दर्ज हो गई है ✓`,
        },
      ],
      domainEvents,
    };
  }
  if (input.kind === 'button_reply' && input.id.startsWith('safety:')) {
    const [, ans, surveyId] = input.id.split(':');
    const score = ans === 'ppe' ? 100 : 0;
    domainEvents.push({ type: 'CHECKIN_COMPLETED', payload: { surveyId, safetyScore: score } });
    return {
      nextState: state,
      outbound: [
        {
          kind: 'text',
          body:
            score === 100
              ? '✓ बिल्कुल सही! (स्कोर: 100/100) मशीन चलाने से पहले हमेशा हेलमेट, दस्ताने और सेफ़्टी शूज़ पहनें।'
              : '⚠️ सही उत्तर है: मशीन चलाने से पहले हमेशा हेलमेट/दस्ताने (PPE) पहनें। कृपया सुरक्षा नियमों का पालन करें।',
        },
      ],
      domainEvents,
    };
  }

  // Payslip follow-up button "Ask a question" (S30, US-510)
  if (input.kind === 'button_reply' && input.id === 'payslip:ask') {
    domainEvents.push({ type: 'QUERY_OPENED', payload: { topic: 'payslip', text: 'Worker asked a question on payslip' } });
    return {
      nextState: state,
      outbound: [{ kind: 'text', body: 'आपका सैलरी स्लिप सवाल OM HR टीम को भेज दिया गया है। वे जल्द ही यहीं जवाब देंगे।' }],
      domainEvents,
    };
  }

  // Assisted OTP match when worker replies with a 6-digit code in idle / assist_otp_wait (US-204)
  if (
    (state.step === 'idle' || state.step === 'assist_otp_wait') &&
    input.kind === 'text' &&
    ctx.verifyAssistOtp
  ) {
    const cleanDigits = input.text.replace(/\s+/g, '');
    if (/^\d{6}$/.test(cleanDigits)) {
      const check = await ctx.verifyAssistOtp(state.workerPhone, cleanDigits);
      if (check.locked) {
        return {
          nextState: state,
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Too many wrong attempts. Please wait 30 minutes before trying again.'
                  : '3 बार गलत कोड डाला गया। कृपया 30 मिनट बाद दोबारा कोशिश करें।',
            },
          ],
          domainEvents,
        };
      }
      if (check.matched && check.join) {
        domainEvents.push({ type: 'ASSIST_OTP_MATCHED', payload: { recordId: check.recordId } });
        return {
          nextState: {
            ...state,
            step: 'choose_language',
            stepData: { ...state.stepData, join: check.join, recordId: check.recordId, route: 'assisted' },
          },
          outbound: [makeLanguageListMessage(state.agencyName, state.lang)],
          domainEvents,
        };
      }
    }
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
        stepData: { ...state.stepData, join: resolved, joinCode: code, route: 'self' },
      };
      domainEvents.push({
        type: 'RECORD_SELF_STARTED',
        payload: { clientId: resolved.clientId, recruiterId: resolved.recruiterId },
      });
      return {
        nextState,
        outbound: [makeLanguageListMessage(state.agencyName, state.lang)],
        domainEvents,
      };
    }
  }

  switch (state.step) {
    // -----------------------------------------------------------------------
    // E2 · Language, Mode, Client Confirm, Consent
    // -----------------------------------------------------------------------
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
        return { nextState: state, outbound: [makeLanguageListMessage(state.agencyName, state.lang)], domainEvents };
      }
      return {
        nextState: { ...state, lang: chosen, step: 'choose_mode' },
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
      const mode =
        input.kind === 'button_reply' && input.id === 'mode:voice'
          ? 'voice'
          : input.kind === 'button_reply' && input.id === 'mode:text'
            ? 'text'
            : null;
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
      return {
        nextState: { ...state, replyMode: mode, step: 'confirm_client' },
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
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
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
        domainEvents.push({ type: 'CONSENT_GIVEN', payload: { textVersion: 'v1.1' } });
        return {
          nextState: {
            ...state,
            step: 'doc:aadhaar_photo',
            stepData: { ...state.stepData, aadhaarAttempts: 0, eaadhaarAttempts: 0, openReviewCaseCount: 0 },
          },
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
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
    }

    // -----------------------------------------------------------------------
    // E3 · Aadhaar QR -> e-Aadhaar PDF Fallback (US-302, US-303)
    // -----------------------------------------------------------------------
    case 'doc:aadhaar_photo': {
      if (input.kind !== 'image') {
        return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'aadhaar_retry') }], domainEvents };
      }

      const attempts = Number(state.stepData.aadhaarAttempts ?? 0) + 1;
      let imgBuf: Buffer | null = null;
      try {
        if (input.inlineBuffer) imgBuf = input.inlineBuffer;
        else if (ctx.downloadMedia) {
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
              stepData: { ...state.stepData, aadhaarDraft: decoded.fields, aadhaarMethod: 'qr' },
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
        if (imgBuf) imgBuf.fill(0);
      }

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

    case 'doc:eaadhaar_pdf': {
      if (input.kind !== 'document') {
        return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'aadhaar_pdf_fallback') }], domainEvents };
      }
      // Keep only mediaId reference (never persist e-Aadhaar PDF!)
      return {
        nextState: {
          ...state,
          step: 'doc:eaadhaar_password',
          stepData: { ...state.stepData, pendingEAadhaarMediaId: input.mediaId },
        },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? 'Please send the e-Aadhaar PDF password (first 4 letters of name in CAPITALS + birth year, e.g. SUNI1998).'
                : 'PDF का पासवर्ड भेजें (नाम के पहले 4 अक्षर बड़े अक्षरों में + जन्म साल, जैसे SUNI1998)',
          },
        ],
        domainEvents,
      };
    }

    case 'doc:eaadhaar_password': {
      if (input.kind !== 'text') {
        return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
      }
      const attempts = Number(state.stepData.eaadhaarAttempts ?? 0) + 1;
      const pwd = input.text.trim();

      if (isValidEAadhaarPasswordFormat(pwd)) {
        const mediaId = state.stepData.pendingEAadhaarMediaId as string | undefined;
        let pdfBuf: Buffer | null = null;
        try {
          if (mediaId && ctx.downloadMedia) {
            const dl = await ctx.downloadMedia(mediaId);
            pdfBuf = dl.buffer;
          }
          const decoded = pdfBuf
            ? await decodeEAadhaarPdf(pdfBuf, pwd, { uidaiCertPem: ctx.uidaiCertPem })
            : { ok: false as const, method: 'eaadhaar_pdf' as const, signatureValid: false };

          if (decoded.ok && decoded.fields) {
            return {
              nextState: {
                ...state,
                step: 'doc:aadhaar_confirm',
                stepData: { ...state.stepData, aadhaarDraft: decoded.fields, aadhaarMethod: 'eaadhaar_pdf' },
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
          if (pdfBuf) pdfBuf.fill(0);
        }
      }

      // Rule 10.2.7: 3 failed PDF attempts -> open aadhaar_unverified review case & move on
      if (attempts >= 3) {
        const openCases = Number(state.stepData.openReviewCaseCount ?? 0) + 1;
        domainEvents.push({ type: 'REVIEW_CASE_OPENED', payload: { caseType: 'aadhaar_unverified', docType: 'aadhaar' } });
        return {
          nextState: {
            ...state,
            step: 'doc:pan_photo',
            stepData: { ...state.stepData, eaadhaarAttempts: attempts, openReviewCaseCount: openCases },
          },
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Our team will verify your Aadhaar separately. Meanwhile, please send a photo of your PAN card 📷'
                  : 'हमारी टीम आपका आधार अलग से जाँच लेगी। तब तक कृपया PAN कार्ड की फ़ोटो भेजें 📷',
            },
          ],
          domainEvents,
        };
      }

      return {
        nextState: { ...state, stepData: { ...state.stepData, eaadhaarAttempts: attempts } },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? 'Password did not open the PDF. Please check and send again (e.g. SUNI1998).'
                : 'पासवर्ड सही नहीं था। कृपया दोबारा जांच कर भेजें (जैसे SUNI1998)।',
          },
        ],
        domainEvents,
      };
    }

    case 'doc:aadhaar_confirm': {
      if (input.kind === 'button_reply' && input.id === 'aadhaar:ok') {
        domainEvents.push({
          type: 'AADHAAR_CONFIRMED',
          payload: { fields: state.stepData.aadhaarDraft, method: state.stepData.aadhaarMethod ?? 'qr' },
        });
        const join = state.stepData.join as JoinCodeResolution | undefined;
        const types = join?.requiredDocTypes ?? ['aadhaar', 'pan', 'marksheet_10', 'bank'];
        const nextDocStep = types.includes('pan')
          ? 'doc:pan_photo'
          : types.includes('marksheet_10')
            ? 'doc:marksheet_photo'
            : 'q:father_name';
        return {
          nextState: { ...state, step: nextDocStep, stepData: { ...state.stepData, panAttempts: 0 } },
          outbound: [
            {
              kind: 'text',
              body:
                nextDocStep === 'doc:pan_photo'
                  ? t(state.lang, 'doc_next_pan')
                  : nextDocStep === 'doc:marksheet_photo'
                    ? '10वीं की मार्कशीट की फ़ोटो भेजें 📷'
                    : '1/3 · आपके पिता का नाम बताइए?',
            },
          ],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'aadhaar:fix') {
        // Rule 10.2.6: Name and DOB from Aadhaar cannot be corrected by chat
        return {
          nextState: state,
          outbound: [
            {
              kind: 'buttons',
              body:
                state.lang === 'en'
                  ? 'Name and DOB from Aadhaar cannot be changed in chat — please update Aadhaar first or ask your recruiter for help.'
                  : 'आधार का नाम और जन्म तिथि चैट से नहीं बदली जा सकती — पहले आधार अपडेट कराएँ या रिक्रूटर से मदद लें।',
              buttons: [{ id: 'aadhaar:ok', title: t(state.lang, 'btn_confirm_ok') }],
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
    }

    // -----------------------------------------------------------------------
    // E3 · PAN Card OCR (US-305, Rule 10.2.8)
    // -----------------------------------------------------------------------
    case 'doc:pan_photo': {
      if (input.kind !== 'image') {
        return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'doc_next_pan') }], domainEvents };
      }
      const attempts = Number(state.stepData.panAttempts ?? 0) + 1;
      let buf: Buffer = input.inlineBuffer ?? Buffer.from('pan');
      if (!input.inlineBuffer && ctx.downloadMedia) {
        buf = (await ctx.downloadMedia(input.mediaId)).buffer;
      }
      const ocr = ctx.ocrPan
        ? await ctx.ocrPan(buf, input.caption)
        : { readable: true, name: 'SUNIL YADAV', pan: 'ABXPY4471K', dob: '12-03-1998' };

      if (ocr.readable && ocr.pan && isValidPan(ocr.pan)) {
        return {
          nextState: {
            ...state,
            step: 'doc:pan_confirm',
            stepData: {
              ...state.stepData,
              panDraft: { name: ocr.name, pan: ocr.pan.toUpperCase(), panMasked: maskPan(ocr.pan), dob: ocr.dob },
            },
          },
          outbound: [
            {
              kind: 'buttons',
              body:
                state.lang === 'en'
                  ? `Read from PAN 👇\nName: ${ocr.name}\nPAN: ${maskPan(ocr.pan)}\nDOB: ${ocr.dob ?? ''}\n\nIs this correct?`
                  : `हमने PAN से पढ़ा 👇\nनाम: ${ocr.name}\nPAN: ${maskPan(ocr.pan)}\nजन्म तिथि: ${ocr.dob ?? ''}\n\nक्या यह सही है?`,
              buttons: [
                { id: 'pan:ok', title: t(state.lang, 'btn_confirm_ok') },
                { id: 'pan:retry', title: t(state.lang, 'btn_something_wrong') },
              ],
            },
          ],
          domainEvents,
        };
      }

      if (attempts >= 3) {
        const openCases = Number(state.stepData.openReviewCaseCount ?? 0) + 1;
        domainEvents.push({ type: 'REVIEW_CASE_OPENED', payload: { caseType: 'unreadable_document', docType: 'pan' } });
        return {
          nextState: {
            ...state,
            step: 'doc:marksheet_photo',
            stepData: { ...state.stepData, panAttempts: attempts, openReviewCaseCount: openCases, marksheetAttempts: 0 },
          },
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Our team will review your PAN photo. Next, please send your 10th marksheet photo 📷'
                  : 'हमारी टीम आपके PAN की फ़ोटो जाँच लेगी। अब 10वीं की मार्कशीट की फ़ोटो भेजें 📷',
            },
          ],
          domainEvents,
        };
      }

      return {
        nextState: { ...state, stepData: { ...state.stepData, panAttempts: attempts } },
        outbound: [
          {
            kind: 'text',
            body:
              state.lang === 'en'
                ? 'Photo was unclear. Hold steady in good light with the whole PAN card visible and send again 📷'
                : 'फ़ोटो साफ नहीं है। अच्छी रोशनी में पूरा PAN कार्ड रखकर बिना हिले दोबारा फ़ोटो भेजें 📷',
          },
        ],
        domainEvents,
      };
    }

    case 'doc:pan_confirm': {
      if (input.kind === 'button_reply' && input.id === 'pan:ok') {
        domainEvents.push({ type: 'PAN_CONFIRMED', payload: { pan: state.stepData.panDraft } });
        const join = state.stepData.join as JoinCodeResolution | undefined;
        const types = join?.requiredDocTypes ?? ['aadhaar', 'pan', 'marksheet_10', 'bank'];
        const nextStep = types.includes('marksheet_10') ? 'doc:marksheet_photo' : 'q:father_name';
        return {
          nextState: { ...state, step: nextStep, stepData: { ...state.stepData, marksheetAttempts: 0 } },
          outbound: [
            {
              kind: 'text',
              body:
                nextStep === 'doc:marksheet_photo'
                  ? state.lang === 'en'
                    ? 'Now please send a photo of your 10th marksheet 📷'
                    : 'अब 10वीं की मार्कशीट की फ़ोटो भेजें 📷'
                  : '1/3 · आपके पिता का नाम?',
            },
          ],
          domainEvents,
        };
      }
      return {
        nextState: { ...state, step: 'doc:pan_photo' },
        outbound: [{ kind: 'text', body: t(state.lang, 'doc_next_pan') }],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E3 · Marksheet + Year & % (US-306)
    // -----------------------------------------------------------------------
    case 'doc:marksheet_photo': {
      if (input.kind !== 'image') {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: 'कृपया 10वीं की मार्कशीट की फ़ोटो भेजें 📷' }],
          domainEvents,
        };
      }
      const attempts = Number(state.stepData.marksheetAttempts ?? 0) + 1;
      let buf: Buffer = input.inlineBuffer ?? Buffer.from('marksheet');
      if (!input.inlineBuffer && ctx.downloadMedia) {
        buf = (await ctx.downloadMedia(input.mediaId)).buffer;
      }
      const ocr = ctx.ocrMarksheet
        ? await ctx.ocrMarksheet(buf, input.caption)
        : { readable: true, board: 'UP Board', name: 'SUNIL YADAV' };

      if (ocr.readable) {
        return {
          nextState: {
            ...state,
            step: 'doc:marksheet_year_pct',
            stepData: { ...state.stepData, marksheetBoard: ocr.board ?? 'State Board' },
          },
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Please tell or type your passing year and percentage (e.g. 2014, 58%).'
                  : 'पास होने का साल और प्रतिशत बताइए या लिखें (जैसे 2014, 58%)।',
            },
          ],
          domainEvents,
        };
      }

      if (attempts >= 3) {
        const openCases = Number(state.stepData.openReviewCaseCount ?? 0) + 1;
        domainEvents.push({
          type: 'REVIEW_CASE_OPENED',
          payload: { caseType: 'unreadable_document', docType: 'marksheet_10' },
        });
        return {
          nextState: {
            ...state,
            step: 'q:father_name',
            stepData: { ...state.stepData, openReviewCaseCount: openCases },
          },
          outbound: [
            {
              kind: 'text',
              body: 'हमारी टीम मार्कशीट जाँच लेगी। अब कुछ सवाल:\n1/3 · आपके पिता का नाम?',
            },
          ],
          domainEvents,
        };
      }
      return {
        nextState: { ...state, stepData: { ...state.stepData, marksheetAttempts: attempts } },
        outbound: [{ kind: 'text', body: 'फ़ोटो साफ नहीं है। अच्छी रोशनी में मार्कशीट की फ़ोटो दोबारा भेजें 📷' }],
        domainEvents,
      };
    }

    case 'doc:marksheet_year_pct': {
      const text = await resolveTextOrVoice(input, state.lang, 'doc:marksheet_year_pct', ctx);
      const parsed = text ? parseYearAndPercent(text) : null;
      if (!parsed) {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: 'कृपया पास होने का साल (जैसे 2014) और प्रतिशत (जैसे 58%) बताइए।' }],
          domainEvents,
        };
      }
      const board = String(state.stepData.marksheetBoard ?? 'UP Board');
      return {
        nextState: {
          ...state,
          step: 'doc:marksheet_confirm',
          stepData: { ...state.stepData, marksheetDraft: { type: 'marksheet_10', board, ...parsed } },
        },
        outbound: [
          {
            kind: 'buttons',
            body: `समझ गए: ${parsed.year} · ${parsed.percent}% · ${board}। क्या यह सही है?`,
            buttons: [
              { id: 'ms:ok', title: t(state.lang, 'btn_confirm_ok') },
              { id: 'ms:fix', title: t(state.lang, 'btn_something_wrong') },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'doc:marksheet_confirm': {
      if (input.kind === 'button_reply' && input.id === 'ms:ok') {
        domainEvents.push({ type: 'MARKSHEET_CONFIRMED', payload: { marksheet: state.stepData.marksheetDraft } });
        return {
          nextState: { ...state, step: 'q:father_name' },
          outbound: [{ kind: 'text', body: '1/3 · आपके पिता का नाम?' }],
          domainEvents,
        };
      }
      return {
        nextState: { ...state, step: 'doc:marksheet_year_pct' },
        outbound: [{ kind: 'text', body: 'कृपया पास होने का साल और प्रतिशत दोबारा बताइए।' }],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E3 · Missing Fields: Father, Nominee, ESIC Family & Existing ESIC IP (US-307)
    // -----------------------------------------------------------------------
    case 'q:father_name': {
      const val = await resolveTextOrVoice(input, state.lang, 'q:father_name', ctx);
      if (!val || val.length < 2) {
        return { nextState: state, outbound: [{ kind: 'text', body: '1/3 · कृपया अपने पिता का नाम लिखें या बोलें।' }], domainEvents };
      }
      return {
        nextState: { ...state, step: 'q:father_confirm', stepData: { ...state.stepData, fatherNameDraft: val } },
        outbound: [
          {
            kind: 'buttons',
            body: `पिता का नाम: ${val}। क्या यह सही है?`,
            buttons: [
              { id: 'father:ok', title: t(state.lang, 'btn_confirm_ok') },
              { id: 'father:fix', title: t(state.lang, 'btn_something_wrong') },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'q:father_confirm': {
      if (input.kind === 'button_reply' && input.id === 'father:ok') {
        domainEvents.push({ type: 'FATHER_CONFIRMED', payload: { fatherName: state.stepData.fatherNameDraft } });
        return {
          nextState: { ...state, step: 'q:nominee_relation' },
          outbound: [
            {
              kind: 'buttons',
              body: '2/3 · PF और ESIC में नॉमिनी कौन होगा?',
              buttons: [
                { id: 'nom:spouse', title: 'पत्नी / पति' },
                { id: 'nom:parent', title: 'माता-पिता' },
                { id: 'nom:other', title: 'कोई और' },
              ],
            },
          ],
          domainEvents,
        };
      }
      return { nextState: { ...state, step: 'q:father_name' }, outbound: [{ kind: 'text', body: 'पिता का नाम दोबारा बताइए।' }], domainEvents };
    }

    case 'q:nominee_relation': {
      const relation =
        input.kind === 'button_reply' && input.id.startsWith('nom:')
          ? input.id.slice(4)
          : input.kind === 'text'
            ? input.text.trim()
            : null;
      if (!relation) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया नीचे से नॉमिनी का रिश्ता चुनें।' }], domainEvents };
      }
      return {
        nextState: { ...state, step: 'q:nominee_details', stepData: { ...state.stepData, nomineeRelation: relation } },
        outbound: [{ kind: 'text', body: 'नॉमिनी का पूरा नाम और जन्म तिथि लिखें (जैसे Savita Devi, 15-05-2000)' }],
        domainEvents,
      };
    }

    case 'q:nominee_details': {
      const val = await resolveTextOrVoice(input, state.lang, 'q:nominee_details', ctx);
      if (!val || val.length < 3) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया नॉमिनी का नाम और जन्म तिथि बताइए।' }], domainEvents };
      }
      const [namePart, dobPart] = val.split(',').map((s) => s.trim());
      domainEvents.push({
        type: 'NOMINEE_CONFIRMED',
        payload: {
          nominee: { name: namePart || val, relation: state.stepData.nomineeRelation ?? 'spouse', dob: dobPart ?? '' },
        },
      });
      return {
        nextState: { ...state, step: 'q:family' },
        outbound: [
          {
            kind: 'buttons',
            body: '3/3 · ESIC इलाज के लिए परिवार में और कौन है?',
            buttons: [
              { id: 'fam:none', title: 'कोई नहीं' },
              { id: 'fam:add', title: 'किसी को जोड़ें' },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'q:family': {
      if (input.kind === 'button_reply' && input.id === 'fam:none') {
        domainEvents.push({ type: 'FAMILY_CONFIRMED', payload: { family: [] } });
        return {
          nextState: { ...state, step: 'q:esic_ip' },
          outbound: [
            {
              kind: 'buttons',
              body: 'क्या आपके पास पहले से ESIC नंबर (IP नंबर) है?',
              buttons: [
                { id: 'esic:yes', title: 'हाँ, है' },
                { id: 'esic:no', title: 'नहीं' },
              ],
            },
          ],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'fam:add') {
        return {
          nextState: { ...state, step: 'q:family_entry' },
          outbound: [{ kind: 'text', body: 'सदस्य का नाम, रिश्ता और जन्म तिथि लिखें (जैसे Savita Devi, पत्नी, 15-05-2000)' }],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
    }

    case 'q:family_entry': {
      const val = await resolveTextOrVoice(input, state.lang, 'q:family', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया सदस्य का विवरण लिखें।' }], domainEvents };
      }
      const existing = (state.stepData.family as Array<Record<string, string>> | undefined) ?? [];
      const [name, relation, dob] = val.split(',').map((s) => s.trim());
      const updated = [...existing, { name: name || val, relation: relation || 'dependent', dob: dob || '' }].slice(0, 6);
      domainEvents.push({ type: 'FAMILY_CONFIRMED', payload: { family: updated } });
      return {
        nextState: { ...state, step: 'q:esic_ip', stepData: { ...state.stepData, family: updated } },
        outbound: [
          {
            kind: 'buttons',
            body: 'क्या आपके पास पहले से ESIC नंबर (IP नंबर) है?',
            buttons: [
              { id: 'esic:yes', title: 'हाँ, है' },
              { id: 'esic:no', title: 'नहीं' },
            ],
          },
        ],
        domainEvents,
      };
    }

    case 'q:esic_ip': {
      if (input.kind === 'button_reply' && input.id === 'esic:no') {
        return {
          nextState: { ...state, step: 'bank:details', stepData: { ...state.stepData, bankMismatchCount: 0, bankInvalidCount: 0 } },
          outbound: [
            {
              kind: 'buttons',
              body: 'आख़िरी चीज़: बैंक खाता। फ़ोटो की ज़रूरत नहीं, बस लिख दें:\nखाता नंबर, IFSC, खाते में नाम',
              buttons: [{ id: 'bank:no_account', title: 'मेरा बैंक खाता नहीं है' }],
            },
          ],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'esic:yes') {
        return {
          nextState: { ...state, step: 'q:esic_ip_entry' },
          outbound: [{ kind: 'text', body: 'कृपया अपना 10 अंकों का ESIC IP नंबर लिखें।' }],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
    }

    case 'q:esic_ip_entry': {
      if (input.kind !== 'text' || !isValidEsicNumber(input.text.trim())) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'ESIC IP नंबर ठीक 10 अंकों का होना चाहिए। कृपया दोबारा लिखें।' }], domainEvents };
      }
      const esicIp = input.text.trim();
      domainEvents.push({ type: 'ESIC_IP_RECORDED', payload: { esicIpNumber: esicIp } });
      return {
        nextState: { ...state, step: 'bank:details', stepData: { ...state.stepData, esicIpNumber: esicIp, bankMismatchCount: 0, bankInvalidCount: 0 } },
        outbound: [
          {
            kind: 'buttons',
            body: `ESIC IP नंबर ${esicIp} नोट किया गया (जाँच क्लाइंट HR द्वारा होगी)।\n\nआख़िरी चीज़: बैंक खाता लिख दें:\nखाता नंबर, IFSC, खाते में नाम`,
            buttons: [{ id: 'bank:no_account', title: 'मेरा बैंक खाता नहीं है' }],
          },
        ],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E3 · Bank Details + IFSC + ₹1 Penny-Drop + Partner Bank (US-308, 309, 311)
    // -----------------------------------------------------------------------
    case 'bank:details':
    case 'bank:partner_wait': {
      if (input.kind === 'button_reply' && input.id === 'bank:no_account') {
        domainEvents.push({ type: 'PARTNER_BANK_STARTED' });
        return {
          nextState: { ...state, step: 'bank:partner_wait' },
          outbound: [
            {
              kind: 'buttons',
              body: 'कोई बात नहीं! आप 5 मिनट में ज़ीरो-बैलेंस पार्टनर बैंक खाता (Video KYC) खोल सकते हैं:\nhttps://partnerbank.saathi.example/open\n\nखाता खुलने के बाद नया खाता नंबर, IFSC और नाम यहीं लिख दें।',
              buttons: [{ id: 'bank:later', title: 'बाद में करेंगे' }],
            },
          ],
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'bank:later') {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: 'ठीक है जी, हम 24 घंटे बाद याद दिलाएंगे। जब खाता खुल जाए तब यहाँ विवरण भेज दें।' }],
          domainEvents,
        };
      }
      if (input.kind !== 'text') {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: 'कृपया खाता नंबर, IFSC कोड और खाते में नाम एक संदेश में लिखें।' }],
          domainEvents,
        };
      }

      const parsed = parseBankDetailsMessage(input.text);
      if (!parsed) {
        return {
          nextState: state,
          outbound: [
            {
              kind: 'text',
              body: 'कृपया तीनों चीज़ें लिखें: खाता नंबर (9-18 अंक), IFSC (जैसे SBIN0007312), और खाते में नाम।',
            },
          ],
          domainEvents,
        };
      }

      const ifscInfo = ctx.lookupIfsc
        ? await ctx.lookupIfsc(parsed.ifsc)
        : { bank: 'State Bank of India', branch: 'Chakan MIDC' };
      if (!ifscInfo) {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: `IFSC ${parsed.ifsc} नहीं मिला। कृपया सही IFSC दोबारा लिखें।` }],
          domainEvents,
        };
      }

      const aadhaarDraft = state.stepData.aadhaarDraft as { name?: string } | undefined;
      const expectedName = aadhaarDraft?.name ?? parsed.holderName;
      const pd = ctx.pennyDrop
        ? await ctx.pennyDrop({ accountNumber: parsed.accountNumber, ifsc: parsed.ifsc, expectedName })
        : { status: 'success' as const, holderName: expectedName.toUpperCase(), ref: 'PD_LOCAL' };

      if (pd.status === 'invalid') {
        const invalidCount = Number(state.stepData.bankInvalidCount ?? 0) + 1;
        // Rule 10.2.10: after 2 failures offer partner bank
        if (invalidCount >= 2) {
          return {
            nextState: { ...state, step: 'bank:details', stepData: { ...state.stepData, bankInvalidCount: invalidCount } },
            outbound: [
              {
                kind: 'buttons',
                body: 'यह बैंक खाता मान्य नहीं मिला। कृपया दूसरा खाता लिखें या पार्टनर बैंक खाता खोलें।',
                buttons: [{ id: 'bank:no_account', title: 'मेरा बैंक खाता नहीं है' }],
              },
            ],
            domainEvents,
          };
        }
        return {
          nextState: { ...state, stepData: { ...state.stepData, bankInvalidCount: invalidCount } },
          outbound: [{ kind: 'text', body: '₹1 जाँच में खाता सही नहीं मिला। कृपया खाता नंबर और IFSC जांच कर दोबारा लिखें।' }],
          domainEvents,
        };
      }

      const bankHolder = pd.holderName ?? parsed.holderName;
      const score = scoreNameMatch(expectedName, bankHolder);
      const source = state.step === 'bank:partner_wait' ? 'partner_bank' : 'own';
      const bankPayload = {
        accountNumber: parsed.accountNumber,
        last4: parsed.accountNumber.slice(-4),
        ifsc: parsed.ifsc,
        bankName: ifscInfo.bank,
        branch: ifscInfo.branch,
        holderNameTyped: parsed.holderName,
        holderNameBank: bankHolder,
        pennydropStatus: pd.status,
        pennydropRef: pd.ref,
        matchScore: score,
        source,
      };

      if (score >= BANK_NAME_MATCH_PASS_THRESHOLD) {
        const res = await advanceAfterBank(
          { ...state, stepData: { ...state.stepData, bankVerified: bankPayload } },
          ctx,
          [{ type: 'BANK_VERIFIED', payload: { bank: bankPayload } }],
        );
        return {
          ...res,
          outbound: [
            {
              kind: 'text',
              body: `✓ बैंक खाता सही है (${ifscInfo.bank}, ${ifscInfo.branch} · ${maskAccountNumber(parsed.accountNumber)})\nखाता धारक: ${bankHolder} · आधार से मेल खाता है ✓`,
            },
            ...res.outbound,
          ],
        };
      }

      // Rule 10.2.9: 1st mismatch -> re-enter once; 2nd mismatch -> review case bank_name_mismatch (flow continues)
      const mismatchCount = Number(state.stepData.bankMismatchCount ?? 0) + 1;
      if (mismatchCount < 2) {
        return {
          nextState: { ...state, stepData: { ...state.stepData, bankMismatchCount: mismatchCount } },
          outbound: [
            {
              kind: 'text',
              body: `बैंक का नाम आधार से मेल नहीं खाता:\nआधार: ${expectedName}\nबैंक: ${bankHolder}\nकृपया अपना खुद का बैंक खाता दोबारा लिखें।`,
            },
          ],
          domainEvents,
        };
      }

      const openCases = Number(state.stepData.openReviewCaseCount ?? 0) + 1;
      const afterMismatch = await advanceAfterBank(
        {
          ...state,
          stepData: { ...state.stepData, bankMismatchCount: mismatchCount, openReviewCaseCount: openCases, bankVerified: bankPayload },
        },
        ctx,
        [
          { type: 'BANK_MISMATCH_SAVED', payload: { bank: bankPayload } },
          {
            type: 'REVIEW_CASE_OPENED',
            payload: {
              caseType: 'bank_name_mismatch',
              aadhaarName: expectedName,
              bankName: bankHolder,
              accountLast4: bankPayload.last4,
              matchScore: score,
            },
          },
        ],
      );
      return afterMismatch;
    }

    // -----------------------------------------------------------------------
    // E4 · Joining Forms OTP Acceptance (US-402) & Drawn Signature (US-403)
    // -----------------------------------------------------------------------
    case 'form:otp_accept': {
      if (input.kind !== 'text') {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया 6 अंकों का कोड भेजें।' }], domainEvents };
      }
      const clean = input.text.replace(/\s+/g, '');
      const forms = (state.stepData.forms as ClientFormStepInfo[] | undefined) ?? [];
      const index = Number(state.stepData.formIndex ?? 0);
      const activeForm = forms[index];
      if (!activeForm) {
        return { nextState: { ...state, step: 'wait:approval' }, outbound: [], domainEvents };
      }

      const ok = ctx.verifyFormOtp
        ? await ctx.verifyFormOtp(activeForm.formTemplateId, clean)
        : clean === String(state.stepData.expectedFormOtp ?? '');

      if (!ok) {
        return {
          nextState: state,
          outbound: [{ kind: 'text', body: 'यह कोड सही नहीं है या समय समाप्त हो गया। कृपया सही 6 अंकों का कोड भेजें।' }],
          domainEvents,
        };
      }

      const nextPrompt = await buildFormPrompt(forms, index + 1, state, ctx);
      return {
        nextState: nextPrompt.nextState,
        outbound: [
          { kind: 'text', body: `✓ ${activeForm.formName} स्वीकार किया गया।` },
          ...nextPrompt.outbound,
        ],
        domainEvents: [
          { type: 'FORM_OTP_ACCEPTED', payload: { formTemplateId: activeForm.formTemplateId, formVersion: activeForm.formVersion } },
          ...nextPrompt.domainEvents,
        ],
      };
    }

    case 'form:drawn_sign': {
      // Drawn signature is completed on the signing page (POST /api/v1/sign/:token).
      const url = String(state.stepData.signingUrl ?? '');
      return {
        nextState: state,
        outbound: [{ kind: 'text', body: `कृपया हस्ताक्षर पूरा करने के लिए लिंक खोलें:\n${url}` }],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E4 · Send-Back Fix (US-406)
    // -----------------------------------------------------------------------
    case 'sent_back_fix': {
      const val = await resolveTextOrVoice(input, state.lang, 'sent_back_fix', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया सही जानकारी लिखें या बोलें।' }], domainEvents };
      }
      const field = String(state.stepData.sentBackField ?? 'nominee');
      domainEvents.push({ type: 'SENT_BACK_FIXED', payload: { field, value: val } });
      return {
        nextState: { ...state, step: 'wait:approval' },
        outbound: [
          {
            kind: 'text',
            body: '✓ आपकी बदली हुई जानकारी अपडेट हो गई है और फिर से स्वीकृति (Step 1) के लिए भेजी गई है।',
          },
        ],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E4 · Worker Final Summary & Fix One Field (US-407, US-408, S21/S22)
    // -----------------------------------------------------------------------
    case 'summary': {
      if (input.kind === 'button_reply' && input.id === 'summary:confirm') {
        domainEvents.push({ type: 'WORKER_CONFIRMED' });
        return {
          nextState: { ...state, step: 'onboarded' },
          outbound: [], // Confirmation service sends S24 onboarded message with employee code
          domainEvents,
        };
      }
      if (input.kind === 'button_reply' && input.id === 'summary:fix') {
        domainEvents.push({ type: 'WORKER_REQUESTED_FIX' });
        return {
          nextState: { ...state, step: 'summary_fix_pick' },
          outbound: [
            {
              kind: 'list',
              body: 'क्या गलत है? चुनें 👇',
              button: 'फ़ील्ड चुनें',
              sections: [
                {
                  rows: [
                    { id: 'fix:father', title: 'पिता का नाम' },
                    { id: 'fix:nominee', title: 'नॉमिनी' },
                    { id: 'fix:address', title: 'पता' },
                    { id: 'fix:bank', title: 'बैंक खाता (पुनः स्वीकृति)' },
                  ],
                },
              ],
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: t(state.lang, 'unexpected_input') }], domainEvents };
    }

    case 'summary_fix_pick': {
      if (input.kind === 'list_reply' && input.id.startsWith('fix:')) {
        const field = input.id.slice(4);
        return {
          nextState: { ...state, step: 'summary_fix_value', stepData: { ...state.stepData, summaryFixField: field } },
          outbound: [{ kind: 'text', body: `कृपया नया सही विवरण लिखें (${field})।` }],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया सूची में से एक फ़ील्ड चुनें।' }], domainEvents };
    }

    case 'summary_fix_value': {
      const val = await resolveTextOrVoice(input, state.lang, 'summary_fix_value', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया सही विवरण लिखें।' }], domainEvents };
      }
      const field = String(state.stepData.summaryFixField ?? 'nominee');
      const major = field === 'bank' || field === 'name' || field === 'dob';
      domainEvents.push({
        type: 'WORKER_FIXED_FIELD',
        payload: { field: major ? field : 'minor', actualField: field, value: val },
      });
      if (major) {
        return {
          nextState: { ...state, step: 'wait:approval' },
          outbound: [
            {
              kind: 'text',
              body: 'बदल दिया ✓ चूँकि यह मुख्य विवरण है, रिकॉर्ड फिर से स्वीकृति के लिए भेजा गया है।',
            },
          ],
          domainEvents,
        };
      }
      return {
        nextState: { ...state, step: 'summary' },
        outbound: [
          {
            kind: 'buttons',
            body: `बदल दिया ✓ (${field}: ${val})\nअब क्या सब सही है?`,
            buttons: [
              { id: 'summary:confirm', title: '✓ सब सही है' },
              { id: 'summary:fix', title: '✎ कुछ गलत है' },
            ],
          },
        ],
        domainEvents,
      };
    }

    // -----------------------------------------------------------------------
    // E6 · Change Request Flow (S32, US-601, Rule 10.2.19)
    // -----------------------------------------------------------------------
    case 'change:pick': {
      if (input.kind === 'list_reply' && input.id.startsWith('cr:')) {
        const fieldGroup = input.id.slice(3) as 'bank' | 'mobile' | 'address' | 'nominee';
        const prompt =
          fieldGroup === 'bank'
            ? 'कृपया नया बैंक खाता नंबर, IFSC कोड और खाते में नाम लिखें। (पहले ₹1 जाँच होगी)'
            : fieldGroup === 'mobile'
              ? 'कृपया अपना नया 10 अंकों का मोबाइल नंबर लिखें।'
              : fieldGroup === 'address'
                ? 'कृपया अपना नया पूरा पता लिखें।'
                : 'कृपया नए नॉमिनी का नाम, रिश्ता और जन्म तिथि लिखें।';
        return {
          nextState: { ...state, step: 'change:value', stepData: { ...state.stepData, crFieldGroup: fieldGroup } },
          outbound: [{ kind: 'text', body: prompt }],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया सूची में से बदलाव चुनें।' }], domainEvents };
    }

    case 'change:value': {
      const val = await resolveTextOrVoice(input, state.lang, 'change:value', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया नया विवरण लिखें।' }], domainEvents };
      }
      const fieldGroup = String(state.stepData.crFieldGroup ?? 'address');

      if (fieldGroup === 'bank') {
        const parsed = parseBankDetailsMessage(val);
        if (!parsed) {
          return {
            nextState: state,
            outbound: [{ kind: 'text', body: 'कृपया नया खाता नंबर, IFSC और नाम एक साथ लिखें।' }],
            domainEvents,
          };
        }
        const ifscInfo = ctx.lookupIfsc
          ? await ctx.lookupIfsc(parsed.ifsc)
          : { bank: 'HDFC Bank', branch: 'Chakan' };
        const pd = ctx.pennyDrop
          ? await ctx.pennyDrop({ accountNumber: parsed.accountNumber, ifsc: parsed.ifsc, expectedName: parsed.holderName })
          : { status: 'success' as const, holderName: parsed.holderName.toUpperCase(), ref: 'CR_PD' };

        if (!ifscInfo || pd.status !== 'success') {
          return {
            nextState: state,
            outbound: [{ kind: 'text', body: '₹1 जाँच में नया बैंक खाता मान्य नहीं मिला। कृपया जांच कर दोबारा लिखें।' }],
            domainEvents,
          };
        }

        const newBank = {
          accountNumber: parsed.accountNumber,
          last4: parsed.accountNumber.slice(-4),
          ifsc: parsed.ifsc,
          bankName: ifscInfo.bank,
          branch: ifscInfo.branch,
          holderNameTyped: parsed.holderName,
          holderNameBank: pd.holderName ?? parsed.holderName,
          pennydropRef: pd.ref,
          matchScore: scoreNameMatch(parsed.holderName, pd.holderName ?? parsed.holderName),
        };
        domainEvents.push({ type: 'CHANGE_REQUEST_CREATED', payload: { fieldGroup: 'bank', newValue: newBank } });
        return {
          nextState: { ...state, step: 'idle' },
          outbound: [
            {
              kind: 'text',
              body: `✓ ₹1 जाँच सफल (${ifscInfo.bank} · ${maskAccountNumber(parsed.accountNumber)})\n📨 बदलाव अनुरोध दर्ज किया गया। स्वीकृति होने तक सैलरी पुराने खाते में जाएगी।`,
            },
          ],
          domainEvents,
        };
      }

      const newValue =
        fieldGroup === 'address'
          ? { formatted: val }
          : fieldGroup === 'mobile'
            ? { phone: val }
            : { name: val };
      domainEvents.push({ type: 'CHANGE_REQUEST_CREATED', payload: { fieldGroup, newValue } });
      return {
        nextState: { ...state, step: 'idle' },
        outbound: [{ kind: 'text', body: `📨 बदलाव अनुरोध दर्ज किया गया (${fieldGroup})। स्वीकृति के बाद आपको सूचित किया जाएगा।` }],
        domainEvents,
      };
    }

    case 'p2:attendance': {
      if (input.kind === 'button_reply' && input.id.startsWith('att:')) {
        const [, action, shift] = input.id.split(':');
        domainEvents.push({ type: 'ATTENDANCE_LOGGED', payload: { action, shift: shift ?? 'general' } });
        return {
          nextState: { ...state, step: 'idle' },
          outbound: [
            {
              kind: 'text',
              body:
                action === 'checkout'
                  ? '✓ आज का चेक-आउट (Check-out) दर्ज हो गया। सुरक्षित घर जाएँ 🙏'
                  : `✓ आज की हाज़िरी (${shift ?? 'general'} शिफ़्ट) दर्ज हो गई!`,
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया ऊपर दिए बटन से हाज़िरी चुनें।' }], domainEvents };
    }

    case 'p2:leave_type': {
      if (input.kind === 'button_reply' && input.id.startsWith('leave:')) {
        const leaveType = input.id.replace('leave:', '');
        return {
          nextState: { ...state, step: 'p2:leave_details', stepData: { ...state.stepData, p2LeaveType: leaveType } },
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Enter date (YYYY-MM-DD) and short reason (e.g. 2027-01-15 family work):'
                  : 'छुट्टी की तारीख (YYYY-MM-DD) और कारण लिखें (जैसे: 2027-01-15 घर का काम):',
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया छुट्टी का प्रकार चुनें।' }], domainEvents };
    }

    case 'p2:leave_details': {
      const val = await resolveTextOrVoice(input, state.lang, 'p2:leave_details', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया तारीख और कारण लिखें।' }], domainEvents };
      }
      const dateMatch = val.match(/\b(\d{4}-\d{2}-\d{2})\b/);
      const fromDate = dateMatch?.[1] ?? new Date().toISOString().slice(0, 10);
      const reason = val.replace(fromDate, '').trim() || 'Personal leave';
      const leaveType = String(state.stepData.p2LeaveType ?? 'casual');
      domainEvents.push({ type: 'LEAVE_REQUESTED', payload: { fromDate, toDate: fromDate, leaveType, reason } });
      return {
        nextState: { ...state, step: 'idle' },
        outbound: [
          {
            kind: 'text',
            body: `📨 छुट्टी का आवेदन (${fromDate} · ${leaveType}) भेज दिया गया है। मंज़ूरी मिलते ही आपको यहीं सूचना मिलेगी।`,
          },
        ],
        domainEvents,
      };
    }

    case 'p2:grievance_cat': {
      if (input.kind === 'button_reply' && input.id.startsWith('grv:')) {
        const category = input.id.replace('grv:', '');
        return {
          nextState: { ...state, step: 'p2:grievance_anon', stepData: { ...state.stepData, p2GrvCategory: category } },
          outbound: [
            {
              kind: 'buttons',
              body:
                state.lang === 'en'
                  ? 'Keep your identity anonymous from factory supervisors?'
                  : 'क्या आप अपना नाम गोपनीय (Anonymous) रखना चाहते हैं?',
              buttons: [
                { id: 'grv_anon:yes', title: state.lang === 'en' ? 'Yes, Anonymous' : 'हाँ, गोपनीय रखें' },
                { id: 'grv_anon:no', title: state.lang === 'en' ? 'Share my name' : 'मेरा नाम दिखाएँ' },
              ],
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया शिकायत का विषय चुनें।' }], domainEvents };
    }

    case 'p2:grievance_anon': {
      if (input.kind === 'button_reply' && input.id.startsWith('grv_anon:')) {
        const anonymous = input.id === 'grv_anon:yes';
        return {
          nextState: { ...state, step: 'p2:grievance_desc', stepData: { ...state.stepData, p2GrvAnon: anonymous } },
          outbound: [
            {
              kind: 'text',
              body:
                state.lang === 'en'
                  ? 'Please describe your concern (text or voice note). It goes directly to HR / POSH Committee:'
                  : 'कृपया अपनी शिकायत लिखकर या बोलकर बताएँ। यह सीधे OM HR / POSH समिति के पास जाएगी:',
            },
          ],
          domainEvents,
        };
      }
      return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया ऊपर दिया विकल्प चुनें।' }], domainEvents };
    }

    case 'p2:grievance_desc': {
      const val = await resolveTextOrVoice(input, state.lang, 'p2:grievance_desc', ctx);
      if (!val) {
        return { nextState: state, outbound: [{ kind: 'text', body: 'कृपया अपनी बात लिखें।' }], domainEvents };
      }
      const category = String(state.stepData.p2GrvCategory ?? 'other');
      const anonymous = Boolean(state.stepData.p2GrvAnon);
      domainEvents.push({
        type: 'GRIEVANCE_OPENED',
        payload: { category, isPosh: category === 'harassment_posh', anonymous, description: val },
      });
      return {
        nextState: { ...state, step: 'idle' },
        outbound: [
          {
            kind: 'text',
            body:
              category === 'harassment_posh'
                ? '🛡️ आपकी गोपनीय POSH रिपोर्ट दर्ज हो गई है। आंतरिक समिति (IC) 24 घंटे के भीतर कार्रवाई करेगी।'
                : '📨 आपकी शिकायत गोपनीय रूप से दर्ज हो गई है। OM HR टीम 48 घंटे के भीतर आपसे संपर्क करेगी।',
          },
        ],
        domainEvents,
      };
    }

    default: {
      return { nextState: state, outbound: [makeMenuMessage(state.lang)], domainEvents };
    }
  }
}
