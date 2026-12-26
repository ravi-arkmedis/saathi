# Saathi — Engineering Decisions Log

This document records implementation choices made where `SPEC.md` is intentionally silent, plus technical spike findings. All choices preserve the invariants in `SPEC.md` Sections 1, 5, 9, 10, and 17.

## M1-01 · PostgreSQL RLS Enforcement via Dedicated `saathi_app` Role
- **Context**: `SPEC.md` Section 5 requires both a Prisma tenancy guard and PostgreSQL Row-Level Security (`SET app.agency_id` per request/transaction). PostgreSQL superusers (such as the migration owner role `saathi`) bypass RLS by default.
- **Decision**: Migrations and seed scripts run using `DATABASE_URL` (owner role `saathi`). Runtime application queries and RLS isolation tests run using `DATABASE_APP_URL` (dedicated `saathi_app` role with `NOSUPERUSER NOBYPASSRLS`), combined with `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on every agency-scoped table.
- **Policy**: Each scoped table policy allows rows where `agency_id = NULLIF(current_setting('app.agency_id', true), '')`, plus an explicit `current_setting('app.platform_bypass', true) = 'on'` only for audited `platform_admin` operations (which never read worker personal data tables — `PersonalDetails`, `BankDetails`, `DocumentItem`, `FormAcceptance`, `ConsentRecord` do NOT allow `platform_bypass`).

## M1-02 · Outbox Table for Transactional Side Effects
- **Context**: `SPEC.md` Section 10.1 specifies an outbox pattern so state-machine effects (WhatsApp messages, emails, jobs, sheet sync) are persisted in the same DB transaction as the state transition and dispatched asynchronously.
- **Decision**: Added an `OutboxEvent` model (agency-scoped where applicable, idempotency key unique) and a `Session` model (for staff/Client HR httpOnly cookie sessions with idle 30 min / absolute 12 h tracking) and `ProcessedWebhookMessage` model (7-day WhatsApp message deduplication per Section 7.1).

## M1-03 · UUID v7 Generation
- **Context**: `SPEC.md` Section 9 specifies UUID v7 for all entity IDs (except `AuditLog.id` which is `BigInt` autoincrement).
- **Decision**: Generate RFC 9562 UUID v7 in TypeScript (`packages/core/src/id.ts` using `crypto.randomBytes` + 48-bit Unix ms timestamp) so IDs are time-sortable and independent of Postgres extensions.

## M1-04 · Aadhaar Secure-QR Spike Findings (Week 1)
- **Context**: `SPEC.md` Section 7.2 identifies the in-process Aadhaar secure-QR reader as the highest technical risk in Week 1.
- **Implementation**: Built `packages/aadhaar` in pure TypeScript + `sharp` (preprocessing pipeline: original, grayscale+normalize, contrast+sharpen, threshold, and 90°/180°/270° rotations) + `zxing-wasm` (WASM ZXing-C++ QR decoder, which supports dense high-version QR codes like UIDAI's ~1.2 KB numeric payload far better than older JS-only decoders) + native Node `zlib.inflateSync` + `crypto.createVerify('RSA-SHA256')`.
- **Format support**: Supports UIDAI Secure QR V2, V3, V4 (explicit version prefix byte/string `'V2'`..`'V4'` and legacy V2 without prefix), email/mobile indicator flags (`0`..`3`), 0xFF delimiter parsing of all 16 demographic fields, last-4 extraction from reference ID (`refId.slice(0, 4)` per UIDAI Secure QR spec where the first 4 digits of the reference ID are the last 4 digits of the Aadhaar number), strict RSA-SHA256 signature verification over `decompressed[0..len-256]`, immediate discarding of the embedded JPEG2000 photo bytes, and `Buffer.fill(0)` zeroing of sensitive buffers in `finally` blocks.
- **e-Aadhaar PDF fallback**: Implemented in-memory encrypted PDF parsing (`packages/aadhaar/src/eaadhaar.ts`) using `pdf-lib` / decryption hook + structural field extraction with zero disk writes and password buffer zeroing. Full UIDAI PKCS#7 PDF digital-signature verification against the live UIDAI root certificate bundle is wired behind `verifyPdfSignature` and ready for validation with consented team e-Aadhaar PDFs before staging UAT.
- **Retention switch**: Respects `AADHAAR_RETENTION=fields|flag_only` (Section 21.1) so counsel can toggle between storing extracted demographic fields or only `{ verified: true, aadhaarLast4 }`.
- **Verification**: Tested with synthetic high-density UIDAI V2/V3/V4 Secure QR codes generated with a test 2048-bit RSA keypair, including rotated, noisy, low-contrast, and blurred phone-photo simulations, plus tampered-signature rejection tests. Real-card accuracy check (≥90% on consented team cards) remains a manual team gate once physical cards are tested on staging.

## M1-05 · OTP Delivery in Dev / Simulator Mode
- **Context**: In local development without SMS/WhatsApp Meta credentials, developers and automated tests need to sign in and test OTP flows cleanly.
- **Decision**: All OTPs are always hashed with a random salt (SHA-256) in `OtpChallenge` — raw OTPs are never stored in DB. In `SMS_PROVIDER=fake` / `WA_PROVIDER=simulator`, the fake SMS adapter writes to an in-memory dev inbox (exposed only when `NODE_ENV !== 'production'` via `/dev/mailbox` and the simulator's recruiter/staff view) and the simulator delivers WhatsApp OTP templates directly to the simulated phone thread.

## M2-01 · Single-Use Signing Link Resolution Under Forced PostgreSQL RLS
- **Context**: Workers opening a drawn-signature link (`/s/:token`) from WhatsApp have no agency session cookie, yet `signing_links` has `FORCE ROW LEVEL SECURITY` enabled.
- **Decision**: Added an additive `SELECT` RLS policy (`signing_link_token_lookup`) permitting a read of the single row matching `token_hash = NULLIF(current_setting('app.signing_token_hash', true), '')`. `GET/POST /api/v1/sign/:token` sets transaction-local `app.signing_token_hash` to resolve `agency_id`, then executes all mutations inside `withAgencyTx(prisma, agency_id, ...)`. No cross-agency listing or enumeration is possible.

