import { describe, expect, it } from 'vitest';
import { createAdaptersFromEnv, withAdapterRetry } from './index.js';
import type { IntegrationCallRecord } from './index.js';

describe('@saathi/adapters — Deterministic Fakes & Retry Wrapper (SPEC Section 7)', () => {
  const adapters = createAdaptersFromEnv();

  it('FakePennyDropAdapter behaves deterministically by last account digit', async () => {
    const invalid = await adapters.pennyDrop.verify({ accountNumber: '1234567890', ifsc: 'SBIN0007312' });
    expect(invalid.status).toBe('invalid');

    const variant = await adapters.pennyDrop.verify({ accountNumber: '1234567899', ifsc: 'SBIN0007312' });
    expect(variant.status).toBe('success');
    expect(variant.holderName).toBe('SUNEEL KUMAR YADAV');

    const ok = await adapters.pennyDrop.verify({
      accountNumber: '381920456112',
      ifsc: 'SBIN0007312',
      expectedName: 'Sunil Yadav',
    });
    expect(ok.status).toBe('success');
    expect(ok.holderName).toBe('SUNIL YADAV');
  });

  it('FakeIfscLookupAdapter resolves bundled SBI Chakan branch and rejects malformed IFSC', async () => {
    const info = await adapters.ifscLookup.lookup('SBIN0007312');
    expect(info?.bank).toBe('State Bank of India');
    expect(info?.branch).toBe('Chakan MIDC');
    expect(await adapters.ifscLookup.lookup('BADIFSC')).toBeNull();
  });

  it('FakeOcrAdapter handles readable and blurry PAN/marksheets', async () => {
    const ok = await adapters.ocr.readPan(Buffer.from('img'), 'pan_sunil.jpg');
    expect(ok.readable).toBe(true);
    expect(ok.pan).toBe('ABXPY4471K');

    const blurry = await adapters.ocr.readPan(Buffer.from('img'), 'blurry_pan.jpg');
    expect(blurry.readable).toBe(false);
  });

  it('withAdapterRetry retries transient errors and records IntegrationCall metrics', async () => {
    const log: IntegrationCallRecord[] = [];
    let attempts = 0;

    const val = await withAdapterRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw new Error('TEMP_503');
        return 'ok';
      },
      { adapter: 'pennydrop', operation: 'verify', retries: 3, baseDelayMs: 5, sink: (r) => { log.push(r); } },
    );

    expect(val).toBe('ok');
    expect(attempts).toBe(3);
    expect(log).toHaveLength(3);
    expect(log[0]?.ok).toBe(false);
    expect(log[2]?.ok).toBe(true);
  });
});
