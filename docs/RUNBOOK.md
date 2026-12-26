# Saathi — Production Runbook (Utho Cloud India)

Reference: `SPEC.md` Sections 16, 17, 19, and 20.

## 1. Architecture & Services
- **VM (Utho India)**: Runs `docker-compose.prod.yml` (`api`, `worker`, `caddy` serving `apps/web` + `apps/sign`).
- **Database**: Utho Managed PostgreSQL 16 (India region) with daily full backups + 7-day PITR.
  - Owner role (`DATABASE_URL`): used **only** for `prisma migrate deploy` release steps.
  - Runtime role (`DATABASE_APP_URL`): non-superuser `saathi_app` (`NOSUPERUSER NOBYPASSRLS`) enforcing PostgreSQL RLS on every agency-scoped table.
- **Object Storage**: Utho S3-compatible private bucket (India region), server-side encryption enabled. Never stores Aadhaar images, full Aadhaar numbers, or e-Aadhaar PDFs.

## 2. Initial Utho Server Provisioning (Vishal)
1. Provision Utho Ubuntu 24.04 VM (India) + Utho Managed PostgreSQL 16 + Utho Object Storage bucket.
2. Create the non-superuser runtime role in Managed Postgres:
   ```sql
   CREATE ROLE saathi_app LOGIN PASSWORD '<strong-secret>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
   GRANT CONNECT ON DATABASE saathi TO saathi_app;
   GRANT USAGE ON SCHEMA public TO saathi_app;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO saathi_app;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO saathi_app;
   ```
3. Point DNS records:
   - `app.<domain>` → Utho VM public IPv4 (Agency Web, Recruiter PWA, Client HR Portal, `/api/*`)
   - `sign.<domain>` → Utho VM public IPv4 (Drawn Signature page `< 300 KB`)
4. Copy `.env.example` → `/opt/saathi/.env.production` and populate:
   - `NODE_ENV=production` (automatically disables `/api/v1/dev/simulator/*` and `/api/v1/dev/mailbox`)
   - `DATABASE_URL` (owner) and `DATABASE_APP_URL` (`saathi_app`)
   - `ENC_KEYS` (32-byte random AES-256 base64 key) & `ENC_KEY_CURRENT=v1`
   - `SESSION_SECRET` (≥ 32 random bytes)
   - `WA_PROVIDER=cloud_api`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN`
   - `UIDAI_CERT_PEM` (official UIDAI public certificate PEM)
   - `AADHAAR_RETENTION=fields` (switch to `flag_only` if counsel requires verified-flag-only storage)
   - Live vendor credentials (`PENNYDROP_*`, `OCR_*`, `STT_*`, `EMAIL_*`, `SMS_*`, `S3_*`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SENTRY_DSN`).

## 3. Meta WhatsApp Business Onboarding
1. Complete Meta Business verification for OM Group and register display name `OM Group · Workforce`.
2. Submit all 60 rows from `docs/whatsapp-templates-meta.csv` (15 templates × 4 languages: `hi`, `or`, `bn`, `en`).
3. Configure Meta webhook URL: `https://app.<domain>/api/v1/webhooks/whatsapp` with `WA_VERIFY_TOKEN` and subscribe to `messages` + `message_status`.
4. Provision the WhatsApp number via `POST /api/v1/platform/whatsapp-numbers` (access token is stored AES-256-GCM encrypted in `whatsapp_numbers`).

## 4. Pre-Production Privacy & Security Gate (SPEC Section 17 — Mandatory)
Before loading any real worker data:
- [ ] `pnpm check:privacy` passes (0 logs/storage writes in `packages/aadhaar/src`).
- [ ] Counsel sign-off obtained on consent text (including Client HR sharing clause) and retention schedule.
- [ ] `NODE_ENV=production` verified (`/api/v1/dev/simulator/numbers` returns `404`).
- [ ] Cross-agency RLS test (`packages/db/src/tenancy.test.ts`) passes against staging DB.
- [ ] Backup & PITR restore drill completed on staging Postgres (`RPO ≤ 1h / RTO ≤ 4h`).
- [ ] External pen test scheduled before scaling past 100 workers.

## 5. Release & Rollback Procedure
- **Release**: Tag `git tag v1.0.0 && git push origin v1.0.0`. GitHub Actions (`.github/workflows/deploy.yml`) runs privacy checks, applies `prisma migrate deploy`, and restarts containers with `docker compose -f docker-compose.prod.yml up -d --build`.
- **Health check**: `curl -fsS https://app.<domain>/health` must return `{"ok":true,"service":"saathi-api","provider":"cloud_api"}`.
- **Rollback**: Re-checkout previous tag (`git checkout v1.0.x`), rebuild containers (`docker compose -f docker-compose.prod.yml up -d --build`). Database migrations are strictly additive so older code remains compatible during rollback.
- **Encryption key rotation**: Add `"v2": "<new-base64-32b>"` to `ENC_KEYS`, set `ENC_KEY_CURRENT=v2`, restart `api` & `worker`. Existing `v1:...` rows decrypt seamlessly while new writes use `v2:...`.
