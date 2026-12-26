import { describe, expect, it } from 'vitest';
import {
  MESSAGE_CATALOGS,
  WHATSAPP_TEMPLATES,
  generateMetaTemplatesCsv,
  handleBotTurn,
  renderTemplateBody,
  t,
} from './index.js';
import type { BotSessionState } from './index.js';

describe('@saathi/bot — 4-Language Catalogs, Meta Templates & Engine (SPEC 12 & 18)', () => {
  it('has identical complete key sets across hi, or, bn, and en (SPEC Section 18)', () => {
    const hiKeys = Object.keys(MESSAGE_CATALOGS.hi).sort();
    for (const lang of ['or', 'bn', 'en'] as const) {
      expect(Object.keys(MESSAGE_CATALOGS[lang]).sort()).toEqual(hiKeys);
      for (const k of hiKeys) {
        expect(MESSAGE_CATALOGS[lang][k]?.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('includes all 15 Meta WhatsApp templates in 4 languages and exports valid CSV', () => {
    expect(WHATSAPP_TEMPLATES).toHaveLength(15);
    const expectedNames = [
      'assist_otp',
      'form_accept_otp',
      'staff_signin_otp',
      'resume_reminder',
      'review_update',
      'sent_back',
      'summary_ready',
      'onboarded',
      'month_end_closed',
      'payslip',
      'change_received',
      'change_result',
      'recruiter_pending',
      'manager_rollup',
      'approver_digest',
    ];
    expect(WHATSAPP_TEMPLATES.map((x) => x.name)).toEqual(expectedNames);

    for (const tpl of WHATSAPP_TEMPLATES) {
      for (const lang of ['hi', 'or', 'bn', 'en'] as const) {
        expect(tpl.bodies[lang]?.length).toBeGreaterThan(10);
      }
    }

    const csv = generateMetaTemplatesCsv();
    expect(csv.startsWith('template_name,category,language,variables,body\n')).toBe(true);
    // Count exact CSV records (each starts with `"<name>","AUTHENTICATION|UTILITY",`)
    const recordMatches = csv.match(/^"[^"]+","(AUTHENTICATION|UTILITY)",/gm) ?? [];
    expect(recordMatches).toHaveLength(60);

    const rendered = renderTemplateBody('assist_otp', 'hi', {
      recruiter: 'मनोज शर्मा',
      client: 'Apex Auto Parts',
      location: 'चाकण',
      code: '481 926',
    });
    expect(rendered).toContain('481 926');
    expect(rendered).toContain('Apex Auto Parts');
  });

  it('walks self-start JOIN CLI01-MS -> language -> mode -> client confirm -> consent -> Aadhaar prompt', async () => {
    const ctx = {
      resolveJoinCode: async (_agencyId: string, code: string) =>
        code === 'CLI01-MS'
          ? {
              clientId: 'cli-1',
              clientName: 'Apex Auto Parts',
              location: 'चाकण',
              recruiterId: 'rec-1',
              recruiterName: 'मनोज शर्मा',
              requiredDocs: ['1️⃣ आधार', '2️⃣ PAN', '3️⃣ 10वीं मार्कशीट', '4️⃣ बैंक खाता'],
            }
          : null,
    };

    let state: BotSessionState = {
      agencyId: 'ag-1',
      agencyName: 'OM Group',
      workerPhone: '+919000044471',
      lang: 'hi',
      step: 'idle',
      stepData: {},
    };

    // 1. JOIN CLI01-MS
    let res = await handleBotTurn(state, { kind: 'text', text: 'JOIN CLI01-MS' }, ctx);
    expect(res.nextState.step).toBe('choose_language');
    expect(res.outbound[0]?.kind).toBe('list');
    state = res.nextState;

    // 2. Choose Hindi
    res = await handleBotTurn(state, { kind: 'list_reply', id: 'lang:hi', title: 'हिंदी' }, ctx);
    expect(res.nextState.step).toBe('choose_mode');
    expect(res.outbound[0]?.kind).toBe('buttons');
    state = res.nextState;

    // 3. Choose Voice
    res = await handleBotTurn(state, { kind: 'button_reply', id: 'mode:voice', title: '🎤 बोलकर' }, ctx);
    expect(res.nextState.step).toBe('confirm_client');
    state = res.nextState;

    // 4. Confirm Client
    res = await handleBotTurn(state, { kind: 'button_reply', id: 'client:yes', title: 'हाँ, सही है' }, ctx);
    expect(res.nextState.step).toBe('consent');
    state = res.nextState;

    // 5. Agree to consent -> Aadhaar photo prompt
    res = await handleBotTurn(state, { kind: 'button_reply', id: 'consent:agree', title: 'सहमत हूँ' }, ctx);
    expect(res.nextState.step).toBe('doc:aadhaar_photo');
    expect(res.domainEvents.some((e) => e.type === 'CONSENT_GIVEN')).toBe(true);
    expect(t('hi', 'doc_intro', { clientName: 'Apex', count: 4, list: '' })).toContain('आधार');
  });
});
