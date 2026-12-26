# Saathi — Build Specification (Phase 1: WhatsApp onboarding for staffing agencies)

Version 1.1 · 26 Dec 2026 · Status: **approved flow, ready to build**

> **What changed in 1.1:** roles simplified to 6 agency/client roles + platform admin (supervisor and signatory merged into **Approver**, recruiter manager is a switch on **Recruiter**); **Client HR** is now a login role with its own portal (section 13.3); ESIC is **collected, not verified** (verification is an open item); **Excel exports** added; **query management** screen added; **voice consent** and **Aadhaar eSign** moved to after the pilot; build tool is **Antigravity** (any coding agent), staging on a small Utho server; **Aadhaar QR reader is spiked first**; dates re-planned from 28 Dec 2026.

This file is the single source of truth for building Saathi end to end. It consolidates every decision made so far (product, workflow, architecture, vendors, hosting, multi-agency design) and specifies every screen, flow, rule, data structure, message and job. All 34 approved screens are included as images in `screens/png/` and as HTML mock-ups in `screens/html/`.

---

## 0. Instructions for the builder (coding agent: Antigravity, Claude Code or similar)

1. **Read this whole file before writing code.** Sections 6 (architecture), 9 (data model), 10 (state machine and rules) and 12 (conversation engine) are the core.
2. **Follow the decisions in section 1 exactly.** Where this spec is silent, choose the simplest option that keeps the rules in section 10 true, and record the choice in `docs/DECISIONS.md`.
3. **Every vendor sits behind an adapter interface with a fake implementation** (section 7). Build and test the whole product against the fakes first. Real vendors are switched on by configuration.
4. **WhatsApp is not available yet** (OM's Meta account is being verified). Build the **WhatsApp simulator** (section 12.9) first; it uses the exact same bot engine and message objects as the real Cloud API adapter.
5. **Multi-agency from day one:** every business table has `agency_id`; every query is scoped by it (section 5). OM Group is simply agency #1.
6. **Screens:** match the mock-ups in `screens/png/` for layout, copy and hierarchy. The HTML in `screens/html/` shows exact colours, spacing and Hindi copy. Do not copy their inline-style markup; rebuild with the component system in section 13.1.
7. **Never store an Aadhaar image, full Aadhaar number or Aadhaar QR payload** — anywhere, including logs, queues, error traces and test fixtures (section 17).
8. **Build order** is in section 20. Each milestone ends with passing tests and seed data so it can be demoed. **Week 1 starts with a spike of the Aadhaar secure-QR reader** (section 7.2): it is the highest technical risk.
11. Items marked **[After pilot]** are designed for (data model, enums, adapter interfaces) but not built in Phase 1. Leave clean extension points; do not build their UI or flows.
9. Write tests for every rule in section 10 and every acceptance criterion in section 14 that can be automated.
10. Sample data on the screens (Apex Auto Parts / CLI01, Sunil Yadav, Manoj Sharma…) is synthetic and must be used as **seed data** (section 19.3). No real worker data may be loaded until OM's counsel approves the consent text.

---

## 1. Decisions log

| # | Date | Decision |
|---|---|---|
| D1 | Dec 2026 | **Not a generic SaaS first.** Build for OM Group (staffing partner) on a reusable core; replicate for other agencies with configuration. Code must still be multi-agency ready (D14). |
| D2 | 7 Dec 2026 | 12 one-week sprints from 7 Dec 2026; project complete by **28 Feb 2027**; pilot go-live target week of 8 Feb 2027. |
| D3 | Dec 2026 | Phase 1 scope frozen to **onboarding on WhatsApp** for OM as staffing partner (section 2). Attendance, shifts, leave, grievances etc. are later phases. |
| D4 | Dec 2026 | **Worker channel is WhatsApp only.** No app, no web sign-in for workers. Hindi first; Odia, Bengali, English also offered. Every step works by buttons and voice. |
| D5 | 14 Dec 2026 | **Approved workflow** = OM Onboarding Workflow Sheet v6 (9 Dec 2026) + OM Worker Platform Internal Build Brief, as drawn in the approved flowchart and the 34 approved screens. |
| D6 | Dec 2026 | **Aadhaar:** read from the card's secure QR (e-Aadhaar PDF as fallback). Keep only name, DOB, gender, address and **last 4 digits**, plus verification result. Never store image, full number or QR payload. (Working assumption pending counsel; must be switchable to "verified yes/no only".) |
| D7 | Dec 2026 | **Form consent:** three methods, configured per client **and per form**: OTP code, drawn signature, Aadhaar eSign (eSign after pilot, D22). |
| D8 | Dec 2026 | **Bank:** worker types account number, IFSC, name; verified by ₹1 **penny-drop**. No cheque/passbook photo. No account → partner-bank link with video KYC. |
| D9 | Dec 2026 | **Two-step approval** (supervisor, then authorised signatory) before the worker sees his summary; **worker confirmation gate** before a record is final. |
| D10 | Dec 2026 | **Outputs:** confirmation email to client HR + OM payroll head; Google Sheet with **one tab per client**, confirmed rows only; employee code series per client (e.g. `CLI01-0147`). |
| D11 | Dec 2026 | **Deploy on Utho Cloud (India)** with Utho managed PostgreSQL. Vishal owns server, database and vendor accounts. (Build tool updated in D17.) |
| D12 | 21 Dec 2026 | **WhatsApp: Meta WhatsApp Cloud API directly** (no BSP markup). Gupshup is the fallback if OM wants an Indian BSP contract. AiSensy/Interakt/WATI are not used. |
| D13 | 21 Dec 2026 | **Start development before WhatsApp is live** using a WhatsApp simulator and Meta's free test number. |
| D14 | 21 Dec 2026 | **Multi-agency ready:** hierarchy Platform → Agency → Company → Client (factory) → Recruiter → Worker. Workers' records are scoped to an agency. Each agency may have its **own WhatsApp number** (via Meta Embedded Signup, Saathi as Tech Provider) or share the Saathi number. |
| D15 | Dec 2026 | **No custom AI model training.** "AI" parts (OCR, speech-to-text, name matching) are rented vendor services or deterministic code. |
| D16 | 21 Dec 2026 | **Tech stack** as in section 6.2 (TypeScript monorepo, Fastify, Prisma, PostgreSQL, pg-boss, React). |
| D17 | 26 Dec 2026 | **Build tool: Google Antigravity** (any coding agent can follow this spec). Code in GitHub; staging on a small Utho server; Replit not used. |
| D18 | 26 Dec 2026 | **Roles simplified:** Admin, HR, Approver, Payroll, Recruiter (+ "manages a team" switch), Client HR; plus Platform admin for the Saathi team. Step 1 / step 2 approvers are assigned **per client**, not by role. |
| D19 | 26 Dec 2026 | **Client HR logs in** (SaaS): sees only their own client's workers; can fill UAN/ESIC numbers, download Excel, manage notification emails. Google Sheet becomes **optional per client**. |
| D20 | 26 Dec 2026 | **ESIC: collect, don't verify** in Phase 1 (nominee, family, existing ESIC IP number if any); client HR registers/updates. ESIC number verification is an open item. |
| D21 | 26 Dec 2026 | **Excel export** (per client, per month: ESIC + bank summary) for agency and Client HR, covering the scope freeze's "Excel to partners". **Query management** screen for HR. |
| D22 | 26 Dec 2026 | **After pilot:** voice consent for workers without a phone; Aadhaar eSign. OTP code and drawn signature cover the pilot. |

---

## 2. Product summary and scope

Saathi lets a staffing agency (first: OM Group) onboard a contract worker **entirely on WhatsApp**, from his first message to his first payslip, with no paper. Nothing reaches payroll or the client's HR until two agency approvers sign off **and** the worker confirms his own summary.

### 2.1 Surfaces

| Surface | Users | Tech |
|---|---|---|
| **WhatsApp bot** | Workers; recruiters and managers (alerts) | WhatsApp Cloud API + conversation engine |
| **Agency web app** ("OM web") | Admin, HR, Approver, Payroll, Recruiter managers | React SPA, desktop-first, responsive ≥ 1024 px |
| **Client HR portal** | Client HR (factory HR) | Same React app, client-scoped area (section 13.3) |
| **Recruiter app** | Field recruiters | Same React codebase, mobile layout, installable PWA, Hindi + English |
| **Signing page** | Workers (from a WhatsApp link) | Lightweight mobile web page, < 300 KB |
| **Outputs** | Client HR, payroll | Google Sheet, emails, WhatsApp payslips |

### 2.2 In scope (Phase 1)

1. Setup: agencies, companies, clients, client control panel, recruiters, managers, users and roles, recruiter QR codes.
2. Joining by two routes: worker self-start (QR / `JOIN` message) or recruiter-assisted (OTP to worker's own phone). Voice consent for workers with no phone is **[After pilot]**.
3. Documents and checks: Aadhaar (secure QR → e-Aadhaar PDF fallback), PAN, marksheets, missing fields by questions, bank details with penny-drop, partner-bank account opening, review queue for exceptions.
4. Paperwork: joining forms accepted by OTP code or drawn signature (Aadhaar eSign **[After pilot]**).
5. Approval step 1 and step 2 (two different Approvers assigned per client), send-back with one correction, worker summary and one-field fix, confirmation.
6. After onboarding: employee code, confirmation email, joining sheet, recruiter app list, twice-daily recruiter alerts and manager roll-ups, onboarding dashboard, month-end auto-close of silent records.
7. Monthly payslips: upload, match by employee code, send on WhatsApp on the client's day.
8. Change requests on confirmed records: step-1 approver then payroll approval, versioned history.
9. Platform: languages, voice notes, worker menu, withdraw consent, audit log, record page, health alerts, WhatsApp simulator.
10. **Client HR portal:** joiners in progress, confirmed workers, UAN/ESIC entry, Excel download, notification emails.
11. **Excel exports** (agency and Client HR) and **query management** for HR.

### 2.3 Out of scope (Phase 1)

Daily attendance and punch machines, shifts, leave, grievances and POSH, check-in calls, safety video/quiz, PF/ESIC status messages, **ESIC number verification**, payroll calculation, factory supervisor screens and factory HR features beyond the Client HR portal (attendance, leave etc.), voice consent and Aadhaar eSign (after pilot), native mobile apps, any AI model training, self-serve agency sign-up and billing (multi-agency is built into the data model but agencies are created by a platform admin).

### 2.4 Success measures (pilot targets, to confirm with OM)

| Measure | Target |
|---|---|
| Median time first message → confirmed | < 1 working day |
| Joiners finishing without a human call | ≥ 70% |
| Records reaching payroll with wrong bank account | 0 |
| Aadhaar images / full numbers stored | 0 |
| Payslips sent to the wrong worker | 0 |

---

## 3. Users, roles and permissions

Workers never sign in; their WhatsApp number (verified by OTP) is their identity. Staff and Client HR sign in with mobile OTP; **Admin, Payroll and any user who is an Approver also need TOTP 2FA**.

A **role** is a bundle of permissions. One person may hold several roles. **Who approves step 1 and step 2 is set per client** in the control panel (S03), not by role.

| Role (code) | Belongs to | Works in | Does |
|---|---|---|---|
| `admin` | Agency | Web | Companies, clients, control panel, recruiters, users, Client HR logins; sees everything in the agency |
| `hr` | Agency | Web | Review cases, queries, dashboard, record page, Excel exports |
| `approver` | Agency | Web | Approves records at the step assigned to them for a client (step 1 or step 2); change-request step 1 where assigned as step-1 approver; send back |
| `payroll` | Agency | Web + emails | Payslips; change-request step 2; Excel exports |
| `recruiter` | Agency | Recruiter app + WhatsApp alerts | Adds workers, waits for OTP, chases pending workers, adds position/salary. **"Manages a team" switch** adds the roll-up and team view of the recruiters reporting to them |
| `client_hr` | **A client** of an agency | Client HR portal + emails | Sees only their client's workers; fills UAN and ESIC numbers; downloads Excel; manages client notification emails |
| `platform_admin` | Saathi team | Platform area | Agencies, WhatsApp numbers, health; **cannot read worker personal data** |

Not roles: the **worker** (WhatsApp only) and email-only recipients.

### 3.1 Permissions matrix (own = only their assigned clients / recruits / team)

| Permission | admin | hr | approver | payroll | recruiter | recruiter (manager) | client_hr |
|---|---|---|---|---|---|---|---|
| Manage companies, clients, control panel | Y | | | | | | |
| Manage recruiters, users, Client HR logins | Y | | | | | | |
| Add worker, see own recruits | | | | | own | own + team | |
| See worker name, phone, status (in progress) | Y | Y | own | Y | own | own + team | own client (name, status, joining date only) |
| See PAN (masked), bank (last 4), DOB, address, nominee | Y | Y | own | Y | | | own client, **confirmed records only** |
| See document photos in review | Y | Y | | | | | |
| Decide review cases | Y | Y | | | | | |
| Approve record (step assigned for that client) | | | own | | | | |
| Send record back | | | own | | | | |
| Change request step 1 / step 2 | | | own (step 1) | Y (step 2) | | | |
| Upload & match payslips | | | | Y | | | |
| Enter UAN / ESIC numbers | Y | Y | | Y | | | own client |
| Queries (list, reply, close) | Y | Y | | | | | |
| Onboarding dashboard | Y | Y | own | Y | | team | own client (simplified) |
| Excel export | Y | Y | | Y | | | own client |
| Audit log | Y | | | | | | |

Rules: **the same user can never give both approvals on one record** — the control panel requires two different approvers per client, and the API re-checks at approval time. All checks happen in the API, never only in the UI. Client HR users are tied to exactly one `Client` of one agency.

**A factory using two agencies:** in Phase 1 each agency creates its own Client HR login for that factory, and each login sees only that agency's workers. Linking them into one factory login is future work; keep `Client` free of assumptions that block it.

## 4. Glossary

| Term | Meaning |
|---|---|
| Agency (tenant) | A staffing/recruiting agency using Saathi. OM Group is agency #1. |
| Company | A legal entity under an agency (e.g. "OM Staffing Services"). Each has 50–60 clients. |
| Client | A factory/business where workers are deployed (e.g. "Apex Auto Parts, Chakan", prefix `CLI01`). |
| Record | One onboarding of one worker for one client. |
| Control panel | Per-client configuration (documents, form methods, payslip day, emails, approvers, code series). |
| Penny-drop | ₹1 credit to a bank account that returns the holder's name. |
| Secure QR | The signed QR on the back of an Aadhaar card. |
| Customer-service window | WhatsApp's 24 h window after a user's last message, during which free-form (non-template) messages are allowed and free. |
| Template | A Meta-approved message the business may send outside the window. |
| Approver | An agency user assigned as step-1 or step-2 approver for a client. |
| Client HR | A user from the client company with access to that client's workers only. |
| [After pilot] | Designed for but not built in Phase 1. |

---

## 5. Multi-agency (tenancy) model

Saathi is built for OM first, but **every row of business data belongs to exactly one agency.**

```
Platform (Saathi)
└── Agency (tenant)            e.g. OM Group
    ├── WhatsAppNumber(s)      own number, or the shared Saathi number
    ├── Company                e.g. OM Staffing Services
    │   └── Client (factory)   e.g. Apex Auto Parts · CLI01
    ├── Users (staff)          roles scoped to agency (+ client scope)
    ├── Client HR users        scoped to one client
    ├── Recruiters → Managers
    └── Records (worker × client) ← workers are scoped through records
```

Rules:

1. Every business table has a non-null `agency_id` (FK). Every repository/query function takes `agencyId` from the authenticated context; there is **no** query path without it. Add a Prisma middleware/extension that throws if a scoped model is queried without `agency_id`, and enable PostgreSQL **Row-Level Security** on scoped tables as a second guard (`SET app.agency_id` per request/transaction).
2. **A worker's phone number is not owned by an agency.** The `Worker` row (phone, language) is global; everything else (records, documents, consent, codes, payslips) is agency-scoped. Agency A can never see that the same phone has a record with agency B.
3. **WhatsApp routing:** every inbound webhook carries `metadata.phone_number_id`. Look it up in `WhatsAppNumber` → `agency_id` (own-number mode). For the **shared** Saathi number, the agency comes from the `JOIN` code / recruiter OTP that opened the conversation; if a worker has open conversations with two agencies on the shared number, the bot asks "Which agency?" (list message) before continuing.
4. Each agency's consent text names **the agency as data fiduciary** and Saathi as processor.
5. Employee code prefixes are unique **within an agency**.
6. `platform_admin` manages agencies and numbers but cannot open worker data (separate admin area; audited).
7. Phase 1 runs with one agency (OM) and one number; the second agency must be **configuration only** (create agency, connect number, create companies/clients).

---

## 6. Architecture

### 6.1 Overview

```mermaid
flowchart LR
  subgraph Channels
    WA[WhatsApp Cloud API]
    SIM[WhatsApp Simulator\n(dev & demo)]
    WEB[Agency web app]
    REC[Recruiter PWA]
    SIGN[Signing page]
  end
  subgraph Backend["API service (Fastify, TypeScript)"]
    GW[Channel gateway\nwebhook + sender]
    BOT[Conversation engine]
    RULES[Record state machine\n& business rules]
    APIS[REST API\nauth, RBAC, tenancy]
    AUD[Audit log]
  end
  JOBS[Worker process\npg-boss jobs]
  DB[(PostgreSQL\nUtho managed)]
  FS[(Object storage\nS3-compatible, India)]
  subgraph Vendors["Vendor adapters (each with a fake)"]
    PD[Penny-drop]
    OCR[OCR]
    STT[Speech-to-text]
    ESIGN[Aadhaar eSign]
    GS[Google Sheets]
    MAIL[Email]
    SMS[SMS]
  end
  WA <--> GW
  SIM <--> GW
  GW --> BOT --> RULES
  WEB --> APIS --> RULES
  REC --> APIS
  SIGN --> APIS
  RULES --> DB
  RULES --> AUD --> DB
  BOT --> FS
  JOBS --> RULES
  JOBS --> GW
  RULES --> Vendors
  JOBS --> Vendors
```

One backend owns every rule. Front ends and the bot never call vendors directly. The Aadhaar QR and e-Aadhaar readers run **in-process** (no vendor) so Aadhaar data never leaves the server.

### 6.2 Tech stack (decided)

| Layer | Choice | Notes |
|---|---|---|
| Language | **TypeScript** everywhere | Node.js 20 LTS |
| Monorepo | **pnpm workspaces** | `apps/*`, `packages/*` |
| API | **Fastify** + `zod` schemas (`fastify-type-provider-zod`) | OpenAPI generated from zod |
| ORM / DB | **Prisma** + **PostgreSQL 16** (Utho managed) | Migrations in repo; RLS policies in raw SQL migrations |
| Jobs / queue | **pg-boss** (Postgres-backed) | No Redis needed; cron + retries + idempotency keys |
| Web apps | **React 18 + Vite + TypeScript + Tailwind CSS**, TanStack Query, React Router | One app with two layouts (agency desktop, recruiter mobile) |
| PWA | `vite-plugin-pwa` | Recruiter app installable |
| Signing page | Vite + vanilla TS (or Preact) | < 300 KB, works on Android Chrome 80+ |
| i18n | `i18next` (web), JSON message catalogs (bot) | `hi`, `or`, `bn`, `en` |
| Auth | Mobile OTP (WhatsApp + SMS fallback), TOTP via `otplib`, httpOnly secure session cookies | Sessions in Postgres |
| PDF | `pdf-lib` (stamp signatures, acceptance certificates, merge fields) | Form templates stored as PDFs with named fields |
| Files | S3-compatible object storage (Utho Object Storage), `@aws-sdk/client-s3` | Private buckets, SSE |
| Crypto | Node `crypto` AES-256-GCM for column encryption; key from env / secret manager | Envelope: `ENC_KEY_ID` + key versions |
| Testing | **Vitest** (unit/integration), **Playwright** (web e2e), simulator-driven bot e2e | Testcontainers or a local Postgres for integration |
| Lint/format | ESLint + Prettier | CI on GitHub Actions |
| Deploy | Docker images → Utho VM (or Utho Kubernetes later); Caddy/Nginx for TLS | Built in Antigravity; code in GitHub; staging on a small Utho server |
| Excel | `exceljs` | Excel exports (section 13.3, US-805, US-902) |
| Observability | `pino` structured logs (no PII), `/health` endpoints, error tracking (Sentry, PII scrubbing on) | |

### 6.3 Repository layout

```
saathi/
├─ apps/
│  ├─ api/            Fastify server: REST API, webhooks, auth, RBAC
│  ├─ worker/         pg-boss job runner (schedules, retries, sends)
│  ├─ web/            React app: agency web (desktop) + recruiter (mobile/PWA)
│  ├─ sign/           Signing page (drawn signature, eSign hand-off)
│  └─ simulator/      WhatsApp simulator UI (dev/demo only)
├─ packages/
│  ├─ core/           Domain: state machine, rules, services (pure TS, heavily tested)
│  ├─ db/             Prisma schema, migrations, RLS SQL, seed
│  ├─ bot/            Conversation engine, steps, message catalogs (hi/or/bn/en)
│  ├─ channels/       WhatsApp Cloud API adapter, simulator adapter, message types
│  ├─ adapters/       Vendor interfaces + real + fake impls (pennydrop, ocr, stt, esign, sheets, email, sms, storage)
│  ├─ aadhaar/        Secure QR decoder + verifier, e-Aadhaar PDF reader (in-process)
│  ├─ i18n/           Shared translation files
│  └─ ui/             Shared React components & design tokens
├─ docs/              DECISIONS.md, RUNBOOK.md, API.md (generated)
├─ screens/           Reference mock-ups (from this spec)
└─ SPEC.md
```

### 6.4 Environments

| Env | Where | Data | Vendors |
|---|---|---|---|
| local | Developer machine (Antigravity) + local Postgres | Seed only | Fakes + simulator |
| staging | Small Utho VM + small managed Postgres | Seed only | Vendor sandboxes; Meta test number |
| production | Utho Cloud, India region | Real (after counsel approval) | Live |

---

## 7. Integrations (adapter interfaces)

Each adapter lives in `packages/adapters/<name>/` with `interface.ts`, `fake.ts`, and one or more real implementations selected by env (`PENNYDROP_PROVIDER=fake|cashfree|setu`, etc.). All calls: timeout, 3 retries with exponential backoff for idempotent calls, metrics, and an entry in `IntegrationCall` (no PII in payload logs).

| Adapter | Interface (sketch) | Real options (Vishal decides) | Fake behaviour |
|---|---|---|---|
| `WhatsAppChannel` | `send(to, message: OutboundMessage, opts)`, `downloadMedia(id)`, `parseWebhook(req)` | **Meta Cloud API (default)**; Gupshup fallback | Simulator adapter (section 12.9) |
| `PennyDrop` | `verify({accountNumber, ifsc}) → {status: 'success'\|'invalid'\|'pending', holderName?, ref}` | Cashfree (~₹3/check), Setu, Razorpay, Decentro | Deterministic by last digit: 0→invalid, 9→name "SUNEEL KUMAR YADAV", else returns seed name |
| `IfscLookup` | `lookup(ifsc) → {bank, branch}` | RBI IFSC dataset (bundled JSON) or vendor | Bundled sample |
| `Ocr` | `readPan(image) → {name, pan, dob, confidence}`; `readMarksheet(image) → {board, name, confidence}` | Google Vision / AWS Textract / KYC vendor | Returns seed values; filename containing `blurry` → unreadable |
| `SpeechToText` | `transcribe(audio, lang) → {text, confidence}` | Google STT v2 (Hindi), Azure, Bhashini | Returns fixed transcript per step |
| `ESign` **[After pilot]** — interface + fake only | `start({pdf, signerName, callbackUrl}) → {redirectUrl, txnId}`; `fetchSigned(txnId)` | Leegality (~₹25/signatory), Zoho Sign, Digio, eMudhra | Redirects to a fake page that "signs" |
| `Sheets` | `ensureTab(sheetId, tabName, columns)`, `appendRow`, `updateRowByKey` | Google Sheets API (service account) | In-memory/CSV file |
| `Email` | `send({to[], subject, html, attachments})` | AWS SES / SendGrid / SMTP | Writes `.eml` to `tmp/mail/` + shows in dev inbox page |
| `Sms` | `sendOtp(phone, code)` | Any DLT-registered provider | Logs to console (dev only) |
| `Storage` | `put/get/delete/signedUrl` | Utho Object Storage (S3 API) | Local filesystem |

### 7.1 WhatsApp Cloud API specifics

- One Meta app (Saathi). Webhook `POST /webhooks/whatsapp` verifies `X-Hub-Signature-256` with the app secret; `GET` handles the verify token.
- Inbound: route by `metadata.phone_number_id` → `WhatsAppNumber` → agency. Deduplicate by `message.id` (store processed ids for 7 days).
- Status callbacks (`sent/delivered/read/failed`) update `MessageLog`.
- Outbound types used: text, interactive **reply buttons (max 3)**, interactive **list (max 10 rows)**, document (PDF), audio (voice prompt), image, template.
- Media: download via media id → stream to the right handler; Aadhaar media is **never** written to storage (section 12.5).
- Keep a per-worker-per-number `lastInboundAt`; free-form messages only if `now - lastInboundAt < 24h`, else a template.
- Templates are registered per agency number and language; names in section 12.7.
- Multi-agency (later): Saathi registers as a Meta **Tech Provider**, agencies connect their own numbers via **Embedded Signup**; store `waba_id`, `phone_number_id`, business token (encrypted) per `WhatsAppNumber`.

### 7.2 Aadhaar secure QR (in-process, `packages/aadhaar`) — **spike in week 1**

Build and test this first, against real cards from team members who consent (test images deleted after the test). Success = ≥ 90% of clear phone photos decode with a valid signature. If the in-house reader can't reach that, fall back to: e-Aadhaar PDF first, or a KYC vendor's secure-QR API behind the same interface (record the decision in `docs/DECISIONS.md`).

- Input: image from WhatsApp (in memory). Detect/decode QR (e.g. `zxing-wasm` or `@zxing/library`; pre-process with `sharp`: grayscale, contrast, rotate attempts).
- Decode per **UIDAI Secure QR specification** (verify against the latest UIDAI document): numeric string → big integer → bytes → decompress → fields separated by delimiter byte 255; version prefix handling (newer "V2"/"V3" formats); last 256 bytes = RSA signature over the data; verify with UIDAI's public certificate (bundled, configurable).
- Extract: name, DOB, gender, address parts, last 4 digits of reference/Aadhaar. **Discard everything else immediately**, including the photo field.
- Return `{ok, fields, signatureValid}`; never log inputs/outputs; zero buffers after use where practical.
- e-Aadhaar PDF: decrypt in memory with worker-provided password (first 4 letters of name in capitals + birth year), verify the PDF digital signature, extract the same fields; never persist the PDF or password.

---

## 8. End-to-end flow

### 8.1 Flowchart

```mermaid
flowchart TD
  subgraph S1[1 · Setup, once per client]
    A1[Admin signs in S01] --> A2[Companies & clients S02] --> A3[Client control panel S03] --> A4[Recruiters & QR S04]
  end
  subgraph S2[2 · Joining]
    B1[Worker scans QR / sends JOIN S05] --> B6[Language + voice/text + consent]
    B3[Recruiter adds worker S06] --> B4[OTP to worker's own WhatsApp S07] --> B5{Code matched? S08}
    B5 -- yes --> B6
    B5 -- no phone --> B7[Voice consent on recruiter phone] --> B8[HR reviews consent S16] --> B6
  end
  subgraph S3[3 · Documents & checks]
    C1[Ask checklist items in order] --> C2[Aadhaar QR read-back S09]
    C2 -- QR fails x2 --> C3[e-Aadhaar PDF S12]
    C2 --> C4[PAN S10] --> C5[Marksheet + year & % S11] --> C6[Missing fields S13] --> C7[Bank typed + ₹1 check S14]
    C7 -- name mismatch x2 / unreadable x3 --> C8[Review case S15/S16]
    C7 -- no account --> C9[Partner bank + video KYC S17] --> C7
    C8 --> C10
    C7 -- verified --> C10[All items verified]
  end
  subgraph S4[4 · Paperwork, approval, confirmation]
    D1[Forms sent; OTP / drawn signature / eSign S18-S19] --> D2[Approval step 1 S20] --> D3[Approval step 2 S20] --> D4[Summary to worker S21]
    D2 -- send back --> D5[Worker fixes one field] --> D2
    D3 -- send back --> D5
    D4 -- something wrong --> D6[Fix one field S22] --> D4
    D4 -- all correct --> D7[Confirmed v1; email S23]
  end
  subgraph S5[5 · After onboarding]
    E1[Employee code + reporting info S24] --> E2[Recruiter list, position & salary S25] --> E3[Joining sheet tab S26]
    E4[10:00 & 17:00 alerts S27/S28] --> E5[Dashboard S29]
    E6[Month end: payslips matched & sent S30/S31]
  end
  subgraph S6[6 · Changes]
    F1[Worker requests change S32] --> F2[Step-1 approver ✓ → Payroll ✓ S33] --> F3[Version N+1; worker told S34]
  end
  A4 --> B1
  A4 --> B3
  B6 --> C1
  C10 --> D1
  D7 --> E1
  E1 --> F1
```

### 8.2 Stage narrative (with screen numbers)

**Stage 1 · Setup (S01–S04).** Agency admin signs in (S01); creates companies and clients (S02); fills each client's control panel (S03): 2–4 required documents of 7, consent method per form, salary-structure switch, payslip day, month-end day, client HR emails, payroll head, step-1 and step-2 approvers, Client HR users, whether to keep a Google Sheet, code series; adds recruiters with clients and manager; each (recruiter, client) gets a QR (S04).

**Stage 2 · Joining (S05–S08).** Self route: worker scans QR or messages `JOIN CLI01-MS`; chooses language, voice/text; confirms client and recruiter; gives data-use consent (S05). Assisted route: recruiter enters client, worker number, name (S06); worker receives a 6-digit OTP on his own WhatsApp and replies with it (S07); recruiter screen stays locked until then (S08). No phone: **[After pilot]** — recruiter will record voice consent and HR accepts it (S16). In the pilot, a worker without his own WhatsApp can use a family member's phone that he controls, with the OTP sent there.

**Stage 3 · Documents & checks (S09–S17).** Items asked one at a time in the control panel's order. Aadhaar QR read and shown back (S09); 2 failed QR reads → e-Aadhaar PDF (S12). PAN (S10), marksheet + year and % (S11). Fields no document carries — father's name, PF/ESIC nominee, ESIC family — asked as short questions (S13). Bank typed; IFSC branch read back; ₹1 penny-drop (S14). Mismatch twice or unreadable after 3 tries → review case (S15, S16). No account → partner bank link, video KYC, then the same check (S17).

**Stage 4 · Paperwork, approval, confirmation (S18–S23).** Forms sent as pre-filled PDFs with audio summaries; accepted by OTP code (S18) or drawn signature (S19); Aadhaar eSign after pilot. Step-1 approver then step-2 approver approve (S20); either may send back one field. Worker gets full summary (S21); can fix one field (S22). On "All correct" the record locks as version 1; email to client HR and payroll head (S23).

**Stage 5 · After onboarding (S24–S31).** Worker gets employee code, reporting date/place/supervisor and optional salary structure (S24). Recruiter sees confirmed, may add position and salary (S25). Record appears in the Client HR portal (C01–C04); row written to the client's sheet tab if the client keeps one (S26). Recruiter pending alerts and manager roll-ups at 10:00 and 17:00 IST (S27, S28). Dashboard (S29). Silent records flagged after 72 h and auto-closed at the client's month end. Payroll uploads payslips; matched by employee code; sent on the client's payslip day 09:00 (S30, S31).

**Stage 6 · Changes (S32–S34).** Worker asks via menu; bank changes penny-dropped first (S32). Step-1 approver then payroll approve (S33); version N+1; emails; sheet updates. Worker told approved/rejected with reason (S34).

---

## 9. Data model

All IDs are UUID v7. Every table has `created_at`, `updated_at`, `created_by` (user/worker/system). Columns marked 🔒 are encrypted at column level (AES-256-GCM, store ciphertext + key version). Scoped tables have `agency_id` and RLS.

### 9.1 Tenancy & organisation

```prisma
model Agency          { id String @id; name String; legalName String; status AgencyStatus; consentEntityName String; defaultLanguage Lang @default(hi); createdAt DateTime @default(now()) }
model WhatsAppNumber  { id String @id; agencyId String?; mode WaMode /* own|shared */; wabaId String; phoneNumberId String @unique; displayNumber String; displayName String; accessToken🔒 String; status String }
model Company         { id String @id; agencyId String; name String; status Status }
model Client          { id String @id; agencyId String; companyId String; name String; location String;
                        codePrefix String /* unique per agency, immutable after first code */; nextCodeNumber Int @default(1);
                        payslipDay Int /*1-28*/; monthEndDay Int /*1-31, clamp*/; clientHrEmails String[];
                        payrollHeadUserId String; approverStep1UserId String; approverStep2UserId String; /* must differ */
                        googleSheetEnabled Boolean @default(false);
                        salaryStructureEnabled Boolean; reportingInfo Json /* gate, time, contact */;
                        sheetTabName String?; status Status }
model ClientDocumentRule { id String @id; agencyId String; clientId String; docType DocType; required Boolean; order Int; extraQuestions Json? }
model FormTemplate    { id String @id; agencyId String; name String; version Int; files Json /* {hi,or,bn,en: {pdfKey, audioKey}} */; mergeFields String[]; active Boolean }
model ClientFormRule  { id String @id; agencyId String; clientId String; formTemplateId String; consentMethod ConsentMethod /* otp|drawn_signature|aadhaar_esign */; order Int }
model User            { id String @id; agencyId String? /* null for platform_admin */; name String; mobile String; email String?;
                        roles Role[] /* admin|hr|approver|payroll|recruiter|client_hr|platform_admin */; clientScope String[] /* empty = all; client_hr = exactly one */;
                        clientId String? /* set for client_hr */; managesTeam Boolean @default(false); managerId String?; totpSecret🔒 String?; mfaEnabled Boolean; status Status; language Lang }
model RecruiterClient { id String @id; agencyId String; recruiterId String; clientId String; shortCode String /* e.g. MS */; qrToken String @unique; active Boolean }
```

Enums: `DocType = aadhaar | pan | marksheet_10 | marksheet_12 | bank | photo | driving_licence`; `Lang = hi | or | bn | en`.

### 9.2 Worker & record

```prisma
model Worker          { id String @id; phone String @unique /* E.164 */; language Lang?; replyMode ReplyMode? /* voice|text */ }
model WorkerAgencyLink{ id String @id; agencyId String; workerId String; displayName String; lastInboundAt DateTime? ; @@unique([agencyId, workerId]) }
model OnboardingRecord{ id String @id; agencyId String; workerId String; clientId String; recruiterId String?;
                        route Route /* self|assisted|voice_consent */; status RecordStatus; currentStep String; pendingSince DateTime?;
                        employeeCode String? @unique; joiningDate DateTime?; position String?; monthlySalary Int?;
                        version Int @default(0); confirmedAt DateTime?; closedReason String?; lastWorkerReplyAt DateTime?;
                        notReplyingSince DateTime?; assistedViaRecruiterPhone Boolean @default(false) }
model PersonalDetails { id String @id; agencyId String; recordId String; version Int;
                        name String; fatherName🔒 String?; dob🔒 String?; gender String?; address🔒 Json?;
                        aadhaarLast4 String?; aadhaarVerifiedAt DateTime?; aadhaarMethod String? /* qr|eaadhaar_pdf */;
                        panMasked String?; panEnc🔒 String?; panName String?;
                        marksheets Json? /* [{type, board, year, percent}] */;
                        nominee🔒 Json? /* {name, relation, dob} */; family🔒 Json? /* [{name, relation, dob}] */;
                        esicIpNumber String? /* existing, as stated by worker; not verified */; uan String? ; esicNumber String? /* filled by client HR / agency */;
                        workerStatedFields String[] /* fields the worker corrected */; @@unique([recordId, version]) }
model BankDetails     { id String @id; agencyId String; recordId String; version Int; accountNumber🔒 String; last4 String; ifsc String;
                        bankName String; branch String; holderNameTyped String; holderNameBank String?; pennydropStatus String; pennydropRef String?;
                        matchScore Int?; source String /* own|partner_bank */; @@unique([recordId, version]) }
model DocumentItem    { id String @id; agencyId String; recordId String; docType DocType; order Int;
                        status DocStatus /* asked|received|read|confirmed|failed|in_review|verified|skipped */;
                        attempts Int @default(0); extracted Json? /* never Aadhaar raw */; photoKey String? /* deleted after confirm */; confirmedAt DateTime? }
model FormAcceptance  { id String @id; agencyId String; recordId String; formTemplateId String; formVersion Int; method ConsentMethod;
                        otpHash String?; signatureKey String?; esignTxnId String?; acceptedAt DateTime?; ip String?; userAgent String?;
                        signedPdfKey String?; status String /* pending|accepted|failed */ }
model Approval        { id String @id; agencyId String; recordId String; step Int /*1|2*/; userId String; decision String /* approved|sent_back */;
                        fieldToFix String?; note String?; decidedAt DateTime }
model ReviewCase      { id String @id; agencyId String; recordId String; type ReviewType /* bank_name_mismatch|unreadable_document|aadhaar_unverified|voice_consent */;
                        openedAt DateTime; assigneeId String?; decision String?; note String?; decidedById String?; decidedAt DateTime?; payload Json }
model ConsentRecord   { id String @id; agencyId String; recordId String; type String /* data_use|recruiter_assist|voice|withdrawal */;
                        method String; textVersion String; evidence Json /* otp hash, voice file key, message ids */; at DateTime }
model ChangeRequest   { id String @id; agencyId String; recordId String; number Int /* CR-0031 */; fieldGroup String /* bank|mobile|address|nominee */;
                        oldValue🔒 Json; newValue🔒 Json; status String /* pending_1|pending_2|approved|rejected */;
                        step1UserId String?; step1At DateTime?; step2UserId String?; step2At DateTime?; rejectReason String?; resultingVersion Int? }
model Payslip         { id String @id; agencyId String; clientId String; month String /* 2027-01 */; fileKey String; parsedCode String?;
                        recordId String?; matchStatus String /* matched|unmatched|removed */; sendAt DateTime?; sentAt DateTime?; deliveryStatus String?; netPayText String? }
model Conversation    { id String @id; agencyId String; workerId String; recordId String?; numberId String; step String; stepData Json; updatedAt DateTime }
model MessageLog      { id String @id; agencyId String?; recordId String?; direction String; kind String; templateName String?; waMessageId String?;
                        status String; error String?; at DateTime /* no message bodies with PII */ }
model OtpChallenge    { id String @id; agencyId String; purpose String /* assist|form|staff_login|mobile_change */; target String; codeHash String;
                        expiresAt DateTime; attempts Int; lockedUntil DateTime?; consumedAt DateTime? }
model SigningLink     { id String @id; agencyId String; recordId String; formAcceptanceId String; tokenHash String @unique; expiresAt DateTime; usedAt DateTime? }
model AuditLog        { id BigInt @id @default(autoincrement()); agencyId String?; actorType String; actorId String?; action String;
                        entity String; entityId String?; before Json? /* masked */; after Json? /* masked */; ip String?; at DateTime }
model IntegrationCall { id String @id; adapter String; operation String; ok Boolean; latencyMs Int; errorCode String?; at DateTime }
model Query           { id String @id; agencyId String; recordId String?; workerId String; topic String /* joining|payslip|change|other */; status String /* open|assigned|answered|closed */;
                        assigneeId String?; messages Json /* [{by, text, at}] */; openedAt DateTime; closedAt DateTime? }
model ClientNotificationEmail { id String @id; agencyId String; clientId String; email String; events String[] /* confirmed|changed|monthly_export */ }
```

### 9.3 What is never stored

| Data | Handling |
|---|---|
| Aadhaar image, full Aadhaar number, QR payload, photo inside QR | Processed in memory only; discarded immediately. Not in DB, storage, logs, queues, error reports or fixtures. |
| e-Aadhaar PDF and its password | Decrypted in memory; never persisted or logged. |
| Document photos (PAN, marksheets) | Deleted 24 h after the item is confirmed; kept only while a review case is open. |
| Raw OTPs and signing tokens | Only salted hashes stored. |
| Full bank account number | Encrypted; only last 4 shown anywhere except the agency web app record page to payroll/admin. Never in emails, sheet, messages or logs. |

### 9.4 Retention (proposal for counsel)

Confirmed records and consent evidence: 8 years after exit. Records closed without joining: deleted after 90 days. Withdrawn consent before confirmation: personal data deleted within 7 days (consent log kept). Voice notes: deleted after transcript confirmed, except voice consent (kept with record). App logs: 30 days. Audit log: 8 years.

---

## 10. Record state machine and business rules

### 10.1 States

```mermaid
stateDiagram-v2
  [*] --> started
  started --> identity_confirmed: OTP matched / self start
  started --> consent_pending_review: voice consent (no phone)
  consent_pending_review --> identity_confirmed: HR accepts
  consent_pending_review --> closed: HR rejects
  identity_confirmed --> collecting_documents: language + consent given
  collecting_documents --> in_review: case opened
  in_review --> collecting_documents: case resolved
  collecting_documents --> forms_pending: all items verified
  in_review --> forms_pending: last case resolved & all verified
  forms_pending --> awaiting_approval_1: all forms accepted
  awaiting_approval_1 --> awaiting_approval_2: step-1 approver approves
  awaiting_approval_1 --> sent_back
  awaiting_approval_2 --> awaiting_worker_confirmation: step-2 approver approves
  awaiting_approval_2 --> sent_back
  sent_back --> awaiting_approval_1: worker fixed field
  awaiting_worker_confirmation --> confirmed: "All correct"
  awaiting_worker_confirmation --> worker_correcting: "Something's wrong"
  worker_correcting --> awaiting_worker_confirmation: minor field
  worker_correcting --> awaiting_approval_1: bank / name / DOB
  confirmed --> confirmed: change request approved (version N+1)
  started --> closed
  identity_confirmed --> closed
  collecting_documents --> closed
  in_review --> closed
  forms_pending --> closed
  awaiting_approval_1 --> closed
  awaiting_approval_2 --> closed
  sent_back --> closed
  awaiting_worker_confirmation --> closed
  worker_correcting --> closed
  closed --> [*]
```

![Record states (approval steps labelled by role in this image; read as step 1 / step 2)](screens/flow/record-states.png)

Implement as a pure function in `packages/core/stateMachine.ts`: `transition(record, event, ctx) → {record', effects[]}` where effects are messages/emails/jobs/audit entries executed by the caller inside the same DB transaction (outbox pattern: effects written to an `Outbox` table and dispatched by the worker process).

### 10.2 Business rules (all must have tests)

1. **One active record per (agency, worker, client).** A second `JOIN` for the same client resumes it.
2. **Assisted OTP:** 6 digits, valid 15 min; 3 wrong tries → locked 30 min; recruiter can resend after 60 s, max 3 resends. Only a reply **from the same phone** counts. Nothing is asked of the worker until matched.
3. **Data-use consent** is required before any document is requested. "No" closes the record with `consent_declined`.
4. **Document order** follows the control panel; **Aadhaar always first** (pre-fills name/DOB/address).
5. **Read-back rule:** every extracted or transcribed value is shown back; stored as confirmed only after the worker taps "Correct". Worker corrections are stored in `workerStatedFields` and highlighted to approvers.
6. Name and DOB from Aadhaar cannot be corrected by chat; the bot explains Aadhaar must be updated first and offers recruiter help.
7. **Aadhaar QR:** 2 failed reads (decode or signature fail) → e-Aadhaar PDF route; 3 failed PDF attempts → review case `aadhaar_unverified`.
8. **Unreadable photo (PAN, marksheet):** up to 3 attempts with tips; then review case `unreadable_document`; the worker moves on to the next item meanwhile.
9. **Bank name match:** normalise (case, punctuation, spaces, initials, honorifics, common Indian spelling variants: ee/i, oo/u, w/v, sh/s, double letters; token-set comparison; middle names optional). Score 0–100; **≥ 90 passes**; below → worker re-enters once; second mismatch → review case `bank_name_mismatch` (flow continues).
10. **Penny-drop failure** (invalid account) → re-type; after 2 failures offer partner bank.
11. **Forms** use the method set for that (client, form). Accepted only by the worker's own number (OTP) or via his single-use signing link.
12. **Approvals:** step 1 then step 2; never the same user for both. Send-back names exactly one field + note (≤ 200 chars); after the fix, approval restarts at step 1.
13. **Worker confirmation:** record confirmed only after "All correct" on the final summary. Changing bank/name/DOB here restarts approvals (bank re-runs penny-drop); other fields return straight to the summary.
14. **Employee code** issued at confirmation: `<prefix>-<n zero-padded to 4>`; atomic increment (`UPDATE … RETURNING` inside the confirmation transaction); never reused.
15. **Joining sheet (optional per client):** only confirmed records; one row per record on the client's tab; agency columns protected; UAN/ESIC entered in the portal sync to the sheet. **Client HR portal** shows confirmed records' details; in-progress joiners show name, status and expected joining date only.
16. **Not replying:** no worker reply for 72 h mid-flow → `notReplyingSince` set; appears in alerts; **auto-closes 23:59 on the client's month-end day** with `no_reply_month_end`.
17. **Reminders:** 4 h, 24 h, 72 h after the last unanswered question; only 08:00–21:00 IST.
18. **Payslips:** matched only by exact employee code in file name or PDF text; unmatched never sent; send 09:00 IST on the client's payslip day.
19. **Change requests:** bank changes need a passing penny-drop before approval; approval writes version N+1 (old versions read-only); salary stays on the old account until approved.
20. **Quiet hours:** no business-initiated messages 21:00–08:00 IST; queued and released at 08:00.
21. **[After pilot]** Voice consent records cannot reach approval until HR accepts the recording.
22. **Withdraw consent** before confirmation: close + delete personal data within 7 days; after confirmation: alert HR, nothing auto-deleted.
23. **Consent text must say** the worker's details are shared with the company where he will work (Client HR access).
24. **ESIC:** collect nominee, family and any existing ESIC IP number the worker states; do not verify in Phase 1; Client HR/agency fills the ESIC number after registration.

---

## 11. API (REST, JSON)

Base `/api/v1`. Auth: session cookie (web), signed link token (signing page), HMAC (webhooks). All agency routes resolve `agencyId` from the session. Errors: `{error: {code, message, field?}}`. Pagination: `?cursor=&limit=` (max 100).

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/otp/request {mobile}` · `POST /auth/otp/verify {mobile, code}` · `POST /auth/totp/verify {code}` · `POST /auth/logout` · `GET /me` |
| Companies & clients | `GET/POST /companies` · `PATCH /companies/:id` · `GET/POST /clients` · `GET/PATCH /clients/:id` · `PUT /clients/:id/document-rules` · `PUT /clients/:id/form-rules` |
| Forms | `GET/POST /form-templates` (multipart: per-language PDF + audio) · `POST /form-templates/:id/versions` |
| Users & recruiters | `GET/POST /users` · `PATCH /users/:id` · `GET/POST /recruiters` · `POST /recruiters/:id/clients` · `POST /recruiter-clients/:id/regenerate-qr` · `GET /recruiter-clients/:id/poster.pdf` |
| Recruiter app | `POST /recruiter/workers {clientId, phone, name, language}` · `GET /recruiter/records/:id/otp-status` (SSE or poll) · `POST /recruiter/records/:id/resend-otp` · `POST /recruiter/records/:id/voice-consent` (audio) · `GET /recruiter/recruits?month=` · `PATCH /recruiter/records/:id {position, monthlySalary}` |
| Records | `GET /records?status=&clientId=&recruiterId=&q=` · `GET /records/:id` (timeline, docs, forms, approvals, versions) · `POST /records/:id/reset-step` · `POST /records/:id/reassign` · `POST /records/:id/close` |
| Review | `GET /review-cases?type=&status=` · `GET /review-cases/:id` · `POST /review-cases/:id/decide {decision, note, fields?}` · `GET /review-cases/:id/media/:n` (short-lived signed URL; not for Aadhaar) |
| Approvals | `GET /approvals?mine=true` · `POST /records/:id/approve {step}` · `POST /records/:id/send-back {step, field, note}` |
| Change requests | `GET /change-requests` · `GET /change-requests/:id` · `POST /change-requests/:id/approve {step}` · `POST /change-requests/:id/reject {step, reason}` |
| Payslips | `POST /payslips/upload {clientId, month}` (multipart PDFs/zip) · `GET /payslips?clientId=&month=` · `POST /payslips/:id/assign {recordId}` · `DELETE /payslips/:id` |
| Dashboard | `GET /dashboard?companyId=&clientId=&recruiterId=&month=` · `GET /exports/records.csv` |
| Audit | `GET /audit?entity=&actor=&from=&to=&action=` |
| Queries | `GET /queries?status=` · `GET /queries/:id` · `POST /queries/:id/assign` · `POST /queries/:id/reply {text}` (sent to worker on WhatsApp) · `POST /queries/:id/close` |
| Exports | `GET /exports/client-month.xlsx?clientId=&month=` (ESIC + bank summary) |
| Client HR portal | `GET /client/joiners` · `GET /client/workers?month=&q=` · `GET /client/workers/:recordId` · `PATCH /client/workers/:recordId {uan, esicNumber}` · `GET /client/exports/month.xlsx?month=` · `GET/PUT /client/notification-emails` |
| Signing page | `GET /sign/:token` · `POST /sign/:token {signaturePng, accepted:true}` · `POST /sign/:token/esign` → redirect |
| Webhooks | `GET/POST /webhooks/whatsapp` · `POST /webhooks/esign/:provider` · `POST /webhooks/pennydrop/:provider` |
| Platform | `GET/POST /platform/agencies` · `GET/POST /platform/whatsapp-numbers` · `GET /platform/health` |
| Dev only | `POST /dev/simulator/inbound` · `GET /dev/simulator/stream` (SSE) · `GET /dev/mailbox` |

---

## 12. WhatsApp conversation engine

### 12.1 Principles

1. One question per message. Max 3 reply buttons; 4–10 options → list message.
2. If the worker chose **voice**, each question also sends a 15–45 s audio prompt (pre-recorded per language; stored as files keyed by message id).
3. Every value read/heard is shown back with **Correct / Change** before it counts.
4. Unexpected input → one gentle re-ask with an example; third unexpected input → offer "Get recruiter's help" (notifies recruiter).
5. Never ask for an Aadhaar number in text. Only password ever asked: e-Aadhaar PDF password.
6. Tone: respectful (आप, जी), short everyday Hindi, no jargon ("कर्मचारी कोड", not "employee ID").
7. Any inbound message during an open record **resumes the current step** and repeats only the current question.

### 12.2 Engine design

```
inbound message → normalise (text | button reply id | list reply id | image | document | audio | location)
  → resolve agency (phone_number_id) → resolve worker → resolve active Conversation
  → step handler(step, stepData, input, ctx) → {nextStep, stepData', outbound[], domainEvents[]}
  → persist + apply domain events via core state machine (one transaction) → enqueue outbound (outbox)
```

- Steps are a typed registry: `defineStep({ id, prompt(ctx), parse(input, ctx), onValid, onInvalid, timeouts })`.
- Button/list reply IDs are stable machine ids (e.g. `lang:hi`, `confirm:yes`, `field:nominee`), never the label text.
- Messages come from catalogs `packages/bot/messages/{hi,or,bn,en}.json` with ICU placeholders. Missing key → fall back hi → en, log `i18n_missing`.
- Voice answers: `SpeechToText.transcribe` → show transcript with Correct/Change; audio > 2 min refused politely.

### 12.3 Step list (worker)

| Step id | Prompt (Hindi reference, see screens) | Valid input | Next |
|---|---|---|---|
| `start` | Triggered by `JOIN <prefix>-<shortCode>` or matched assist OTP | — | `choose_language` |
| `choose_language` | "नमस्ते! यह OM Group है 🙏 अपनी भाषा चुनें।" list: हिंदी, ଓଡ଼ିଆ, বাংলা, English | list id | `choose_mode` |
| `choose_mode` | "आप कैसे जवाब देना चाहेंगे?" 🎤 बोलकर / ⌨️ लिखकर | button | `confirm_client` |
| `confirm_client` | "आप Apex Auto Parts, चाकण के लिए जुड़ रहे हैं, रिक्रूटर मनोज शर्मा के ज़रिए। क्या यह सही है?" | yes/no | `consent` / close |
| `consent` | Consent text + audio; Agree / No / More info | button | `doc:<first>` |
| `doc_intro` | "Apex Auto Parts के लिए 4 चीज़ें चाहिए, एक-एक करके: 1️⃣ आधार 2️⃣ PAN 3️⃣ 10वीं मार्कशीट 4️⃣ बैंक खाता" | — | first doc step |
| `doc:aadhaar_photo` | "पहले आधार का पीछे वाला हिस्सा (QR वाला) की फ़ोटो भेजें 📷" | image | `doc:aadhaar_confirm` / retry / `doc:eaadhaar_pdf` |
| `doc:aadhaar_confirm` | Read-back card: नाम, जन्म तिथि, लिंग, पता, आधार XXXX XXXX 4471 — "क्या यह सही है?" ✓ हाँ / ✎ कुछ गलत है | button | next doc / `fix_field` |
| `doc:eaadhaar_pdf` | "QR फिर भी नहीं पढ़ा। e-आधार PDF भेज दें।" (+ how-to audio) | document (PDF) | `doc:eaadhaar_password` |
| `doc:eaadhaar_password` | "PDF का पासवर्ड भेजें (नाम के पहले 4 अक्षर + जन्म साल, जैसे SUNI1998)" | text | confirm / retry |
| `doc:pan_photo` → `doc:pan_confirm` | "अब PAN कार्ड की फ़ोटो भेजें।" → read-back (PAN masked `ABXPY••••K`) | image / button | next |
| `doc:marksheet_photo` → `doc:marksheet_year_pct` → confirm | "10वीं की मार्कशीट की फ़ोटो भेजें।" → "पास होने का साल और प्रतिशत बताइए" → "समझ गए: 2014 · 58% · UP बोर्ड। सही है?" | image / text|voice / button | next |
| `q:father_name` | "1/3 · आपके पिता का नाम?" | text/voice → read-back | `q:nominee_relation` |
| `q:nominee_relation` → `q:nominee_details` | "2/3 · PF और ESIC में नॉमिनी कौन होगा?" पत्नी / माता-पिता / कोई और → name + DOB | button, text/voice | `q:family` |
| `q:family` | "3/3 · ESIC इलाज के लिए परिवार में और कौन है?" कोई नहीं / किसी को जोड़ें (≤ 6) | button | `q:esic_ip` |
| `q:esic_ip` | "क्या आपके पास पहले से ESIC नंबर (IP नंबर) है?" हाँ, है / नहीं → if yes, type it (10 digits) and read back | button, text | `bank:details` |
| `bank:details` | "आख़िरी चीज़: बैंक खाता। फ़ोटो की ज़रूरत नहीं, बस लिख दें: खाता नंबर, IFSC, खाते में नाम" + button "मेरा बैंक खाता नहीं है" | text (parse 3 fields, any order) | `bank:checking` / `bank:no_account` |
| `bank:checking` | "IFSC से बैंक मिला: SBI, चाकण शाखा ✓ ⏳ खाते में ₹1 भेजकर जाँच रहे हैं…" | async result | `bank:ok` / mismatch / invalid |
| `bank:no_account` | Partner bank explanation; खाता खोलें / बाद में → link → wait for typed new account | button / text | `bank:checking` |
| `forms:send` | "📄 जॉइनिंग के 4 फ़ॉर्म…" PDFs one by one with 🔊 सुनें + method button | — | per form |
| `form:otp_accept` | "कोड: 552 190 यही कोड यहाँ भेजें।" | text code | next form |
| `form:drawn_sign` | "✍️ PF फ़ॉर्म 11 पर हस्ताक्षर चाहिए। लिंक खोलकर उंगली से साइन करें।" | link completion (webhook from signing page) | next form |
| `form:esign` | "Sign with Aadhaar" link | eSign callback | next form |
| `wait:approval` | (no prompt; optional "OM की टीम जाँच रही है") | — | `summary` / `sent_back_fix` |
| `sent_back_fix` | Template naming the field + approver note | field value | `wait:approval` |
| `summary` | "📋 आपकी पूरी जानकारी · एक बार देख लें" + card + ✓ सब सही है / ✎ कुछ गलत है | button | `onboarded` / `summary_fix` |
| `summary_fix` | "क्या गलत है?" list of fields → new value → "बदल दिया ✓ … अब सब सही है?" | list/text | `summary` or `wait:approval` |
| `onboarded` | "🎉 बधाई हो सुनील जी! आप जुड़ गए। आपका कर्मचारी कोड: CLI01-0147" + reporting info + salary structure PDF | — | `menu` |
| `menu` | List: जॉइनिंग जारी रखें / मेरी जानकारी बदलें / सैलरी स्लिप / OM से बात करें / सहमति वापस लें | list | per item |
| `change:*` | "क्या बदलना है?" बैंक खाता / मोबाइल नंबर / पता / नॉमिनी → value → (penny-drop / OTP to new number) → "📨 अनुरोध भेजा: CR-0031" | | `menu` |

### 12.4 Recruiter & manager messages

Recruiters and managers receive **templates only** (alerts, OTP for staff login, approver digests). They don't converse with the bot in Phase 1, except **voice-consent mode** where the worker uses the recruiter's phone for that record (all messages tagged `assisted`).

### 12.5 Media handling

| Step expects | Accept | Handling |
|---|---|---|
| Aadhaar photo | image/jpeg, png, heic ≤ 16 MB | Download to memory → `aadhaar.decodeQr` → discard buffer. Never call `Storage.put`. |
| e-Aadhaar | application/pdf ≤ 10 MB | Memory only; await password; discard. |
| PAN / marksheet | image or PDF | Store encrypted in `Storage` (`photoKey`) → OCR → purge 24 h after confirm. |
| Voice note | audio/ogg (opus) ≤ 2 min | STT → transcript → delete audio after confirm (keep only voice-consent recordings). |

### 12.6 Timeouts and retries

| Situation | Behaviour |
|---|---|
| Worker silent mid-flow | Reminder templates at 4 h, 24 h, 72 h; flag not replying at 72 h; close at client month end |
| Assist OTP not entered | Expires 15 min; recruiter resend (max 3) |
| Form OTP not returned | Expires 10 min; "Accept" again → new code |
| Signing link unused | Expires 24 h; reminder at 4 h; new link on request |
| Penny-drop slow | Show "checking" immediately; push result; vendor timeout 120 s then 1 retry |
| WhatsApp send failure | Retry 3× over 10 min, then alert |
| Media download failure | Ask worker to send again |

### 12.7 Templates (register per agency number, per language: hi, or, bn, en)

| Name | Category | When | Variables |
|---|---|---|---|
| `assist_otp` | Authentication | Recruiter starts assisted joining | recruiter, client, location, code |
| `form_accept_otp` | Authentication | Worker taps Accept outside the 24 h window (inside the window send free-form) | code, form name |
| `staff_signin_otp` | Authentication | Staff sign-in | code |
| `resume_reminder` | Utility | 4 h / 24 h / 72 h | name, what's pending |
| `review_update` | Utility | Review case decided | name, outcome, next step |
| `sent_back` | Utility | Approver sends back | name, field, note |
| `summary_ready` | Utility | Both approvals done | name |
| `onboarded` | Utility | Confirmed | name, employee code, report date/time/place, supervisor |
| `month_end_closed` | Utility | Auto-close | name, client |
| `payslip` | Utility | Payslip day 09:00 | month, employee code, net pay, document |
| `change_received` | Utility | CR created | CR number, field |
| `change_result` | Utility | CR decided | CR number, outcome, reason/effective month |
| `recruiter_pending` | Utility | 10:00 & 17:00 | recruiter, count, list (≤ 10 lines) |
| `manager_rollup` | Utility | 10:00 & 17:00 | manager, per-recruiter lines, totals |
| `approver_digest` | Utility | 10:00 & 15:00 working days | approver, count waiting |

Template texts live in `packages/bot/templates/*.json` and are exported to a CSV for submission to Meta.

### 12.8 Interactive message objects

Define a channel-neutral `OutboundMessage` union in `packages/channels`:

```ts
type OutboundMessage =
  | { kind: 'text'; body: string }
  | { kind: 'buttons'; body: string; buttons: { id: string; title: string }[] /* ≤3, title ≤20 chars */; footer?: string }
  | { kind: 'list'; body: string; button: string; sections: { title?: string; rows: { id: string; title: string; description?: string }[] }[] /* ≤10 rows */ }
  | { kind: 'document'; fileKey: string; filename: string; caption?: string }
  | { kind: 'audio'; fileKey: string }
  | { kind: 'image'; fileKey: string; caption?: string }
  | { kind: 'template'; name: string; language: Lang; params: Record<string, string>; documentKey?: string };
```

The Cloud API adapter maps these to Graph API payloads; the simulator renders them.

### 12.9 WhatsApp simulator (build first)

A dev/staging-only web app (`apps/simulator`) that looks like WhatsApp (see the worker screens in `screens/png/F05…F34`):

- Left: list of simulated phones (create any number, e.g. `+91 98765 44471`); choose which agency number it is chatting with.
- Right: chat view rendering every `OutboundMessage` kind (buttons, lists, documents with download, audio players, templates styled differently), with composer supporting **text, button taps, list picks, image upload, PDF upload, voice-note upload (audio file)**, and a "jump clock +4h/+24h/+72h" control for testing reminders.
- Talks to the API through `POST /dev/simulator/inbound` (same normaliser as the real webhook) and receives outbound messages through SSE.
- Also shows a **recruiter phone** view to see alert templates.
- Disabled when `NODE_ENV=production`.

Meta's free test number is used in staging for real-device checks of buttons, lists, media and voice.

---

## 13. Screens

### 13.1 Design system

| Token | Value | Use |
|---|---|---|
| `--brand` | `#075e54` | Header bar, primary buttons, active tab, links |
| `--brand-dark` | `#04403a` | Hover/pressed |
| `--ink` | `#11201a` | Main text |
| `--ink-2` | `#3d5560` | Secondary text |
| `--muted` | `#5a6a63` | Hints, captions |
| `--line` | `#dde4df` | Borders |
| `--line-2` | `#eef1ef` | Row dividers, muted chips |
| `--bg` | `#f3f5f2` | Page background |
| `--card` | `#ffffff` | Cards |
| `--ok-bg / --ok` | `#e3f5ec / #0e7a4f` | Success chips |
| `--warn-bg / --warn` | `#fdf3dc / #835400` | Pending chips |
| `--bad-bg / --bad` | `#fdebe3 / #a8360a` | Error / not replying chips |
| WhatsApp chat bg / out bubble | `#efeae2 / #d9fdd3` | Simulator |

Typography: **Figtree** (Latin) + **Noto Sans Devanagari** (Hindi), weights 400–800. Sizes: page title 28–32/800, section title 18–20/700, body 15–16, small 13. Radius: cards 14–16, buttons/inputs 10–12, chips 99. Min touch target 44 px (recruiter app 48 px). Components: AppHeader with agency switcher + tabs, Card, Table (sortable, sticky header), StatusChip (ok/warn/bad/mute), KPI tile, Field, Toggle, Segmented control, Checkbox list with drag order, Drawer/Detail panel, Confirm dialog, Toast, EmptyState, BottomNav (recruiter).

Agency web nav tabs: **Onboarding · Approvals · Review · Change requests · Payslips · Clients and setup** (+ Users, Audit under admin menu). Recruiter bottom nav: **Add worker · My recruits · Alerts**.

### 13.2 Screen catalogue

Images: `screens/png/<file>.png` · HTML reference: `screens/html/<file>.dc.html`. Route names are suggestions.

---

#### S01 · Staff sign-in — agency web · `/login`
![S01](screens/png/F01-Sign-in.png)
- Left brand panel ("Every worker verified, paid right and heard."); right card: mobile number → "Code sent by SMS and WhatsApp" → 6-box code input → Sign in; Hindi/English toggle; resend timer; "Extra step for admin and payroll" (TOTP).
- Stories: US-101. API: `/auth/otp/*`, `/auth/totp/verify`.

#### S02 · Companies and clients — agency web · `/setup/clients`
![S02](screens/png/F02-OM-clients.png)
- Left hierarchy panel: staffing partner → companies with client counts. Main: client table (name+location, code series, documents asked, form methods, payslip day, recruiters, joined this month, status chip) + "Add client"; search; pagination 50.
- Stories: US-102.

#### S03 · Client control panel — agency web · `/setup/clients/:id`
![S03](screens/png/F03-OM-client-setup.png)
- Card 1 Documents (7 types, checkbox + drag order, Aadhaar and bank locked on, 2–4 rule, notes "Always asked", "Year and % asked"). Card 2 Forms: per form segmented OTP code / Drawn signature / Aadhaar eSign. Card 3 Pay, people, codes: salary structure toggle, payslip day, client HR email(s), payroll head, code series & next code, approvers. Recruiter QR section: QR, `JOIN CLI01` text, Download poster, Copy link. "Save changes" (disabled until valid).
- Stories: US-103, 104, 105, 107.

#### S04 · Recruiters and managers — agency web · `/setup/recruiters`
![S04](screens/png/F04-OM-recruiters.png)
- Table: recruiter (+masked phone), clients, manager, joined this month, pending now, status (Active/Invited/Inactive); "Add recruiter"; explainer cards (what a recruiter gets / what a manager gets).
- Stories: US-106, 107, 108.

#### S05 · Worker starts on his own (QR) — WhatsApp
![S05](screens/png/F05-WA-self-start.png)
- `JOIN CLI01-MS` → language list → reply mode → confirm client & recruiter (then consent, not shown).
- Stories: US-201, 202.

#### S06 · Recruiter adds a worker — recruiter app · `/r/add`
![S06](screens/png/F06-REC-add-worker.png)
- Client select (own clients), worker mobile (focus), name as he says it, language; "Send code to worker"; info box.
- Stories: US-203.

#### S07 · Worker confirms with OTP — WhatsApp
![S07](screens/png/F07-WA-assisted-otp.png)
- `assist_otp` template with recruiter, client, large code `481 926`, warning; worker replies code; thanks; language; mode.
- Stories: US-204, 202.

#### S08 · Recruiter waits for the code — recruiter app · `/r/records/:id/waiting`
![S08](screens/png/F08-REC-waiting.png)
- Countdown ring, masked number, lock message; "✓ Code matched · Handed over to Sunil"; "No phone of his own? Record his voice consent"; resend / wrong number.
- Stories: US-205, 206.

#### S09 · Aadhaar read from QR — WhatsApp
![S09](screens/png/F09-WA-aadhaar.png)
- Checklist intro → ask for back side photo → read-back card (name, DOB, gender, address, XXXX XXXX 4471) → yes/something wrong → note "आधार की फ़ोटो और पूरा नंबर सेव नहीं होता".
- Stories: US-301, 302, 304.

#### S10 · PAN — WhatsApp
![S10](screens/png/F10-WA-pan.png)
- PAN photo → read-back (name, masked PAN, DOB) → confirm → ask marksheet.
- Stories: US-305, 304.

#### S11 · Marksheet, year and % — WhatsApp
![S11](screens/png/F11-WA-marksheet.png)
- Photo → ask year & % (voice) → "समझ गए: 2014 · 58% · UP बोर्ड" confirm.
- Stories: US-306.

#### S12 · Aadhaar QR fails → e-Aadhaar PDF — WhatsApp
![S12](screens/png/F12-WA-aadhaar-retry.png)
- Second failed QR → e-Aadhaar instructions (how to download, recruiter help) → PDF → password → "✓ आधार सत्यापित".
- Stories: US-303.

#### S13 · Missing fields — WhatsApp
![S13](screens/png/F13-WA-missing-fields.png)
- 1/3 father's name (voice → read-back), 2/3 nominee relation + name/DOB, 3/3 ESIC family.
- Stories: US-307.

#### S14 · Bank details + ₹1 check — WhatsApp
![S14](screens/png/F14-WA-bank.png)
- Typed account/IFSC/name → branch from IFSC → checking → "✓ बैंक खाता सही है … SUNIL YADAV · आधार से मेल खाता है" → all documents received.
- Stories: US-308.

#### S15 · Name mismatch / unreadable photo — WhatsApp
![S15](screens/png/F15-WA-mismatch.png)
- Mismatch shows both names, re-type; second mismatch → "हमारी टीम जाँच करेगी"; unreadable photo tips; item stays pending.
- Stories: US-309, 312.

#### S16 · Review cases — agency web · `/review`
![S16](screens/png/F16-OM-review.png)
- Queue (worker, reason, waiting, status), oldest first; detail panel: Aadhaar name vs bank name, account last 4, match score chip; actions Accept: same person / Ask for another account / Call; "Every decision is logged". Same screen handles unreadable documents (shows photos, type fields) and voice consent (play recording + script).
- Stories: US-310, 206.

#### S17 · No bank account → partner bank — WhatsApp
![S17](screens/png/F17-WA-no-bank.png)
- Zero-balance account explanation → Open account link → video KYC done → type new account + IFSC → verified.
- Stories: US-311.

#### S18 · Forms accepted by OTP — WhatsApp
![S18](screens/png/F18-WA-forms.png)
- Appointment letter PDF + listen + accept → code → accepted; summary of accepted forms with times; PF Form 11 needs drawn signature → link.
- Stories: US-401, 402.

#### S19 · Drawn signature page — signing page · `/s/:token`
![S19](screens/png/F19-SIGN-drawn.png)
- Header (secure domain, form name, 2/2), declaration text + view full form + listen, signature pad, clear/redo, timestamp, consent tick, "साइन जमा करें" (disabled until ≥ 20 points + tick), note about eSign.
- Stories: US-403, 404.

#### S20 · Approvals — agency web · `/approvals`
![S20](screens/png/F20-OM-approvals.png)
- Queue (worker, step 1 chip, step 2 chip, ready since); detail: step cards (step 1 approved 09:38 / step 2 waiting; the mock-up labels them supervisor / authorised signatory — show each approver's name with "Step 1" / "Step 2"), checklist of every item with result and method/time; Approve / Send back with one correction / View documents.
- Stories: US-405, 406.

#### S21 · Worker summary — WhatsApp
![S21](screens/png/F21-WA-summary.png)
- Note "approved by both" → full summary card (name, father, DOB, mobile, bank last 4, nominee, client, joining date) → ✓ सब सही है / ✎ कुछ गलत है.
- Stories: US-407.

#### S22 · Fix one field — WhatsApp
![S22](screens/png/F22-WA-summary-fix.png)
- Field list → new value → "बदल दिया ✓ … अब सब सही है?" → ✓.
- Stories: US-408.

#### S23 · Confirmation email — email
![S23](screens/png/F23-EMAIL-confirmed.png)
- Subject "Joining confirmed: Sunil Yadav · CLI01-0147"; field table (masked); approvers; sheet note; attachment signed forms PDF; footer "No Aadhaar image or full Aadhaar number is ever sent or stored."
- Stories: US-409.

#### S24 · Onboarded — WhatsApp
![S24](screens/png/F24-WA-onboarded.png)
- Congratulations + large employee code; reporting date/time/gate/supervisor; salary structure PDF (if enabled); payslip day; background checks note.
- Stories: US-501.

#### S25 · My recruits — recruiter app · `/r/recruits`
![S25](screens/png/F25-REC-recruits.png)
- Counters (started/confirmed/pending); today's list with status chips; confirmed row expands to Position + Monthly salary + Save; not-replying row with Call button.
- Stories: US-502, 503.

#### S26 · Joining sheet — Google Sheet
![S26](screens/png/F26-SHEET-client-tabs.png)
- One spreadsheet per company; tab per client "CLI01 Apex Auto Parts"; columns: Employee code, Name, Mobile (masked), Joined, Position, Salary, Father, DOB, PAN (masked), Bank (last 4), IFSC, UAN, ESIC no., Confirmed. UAN/ESIC blank for client HR.
- Stories: US-504.

#### S27 · Recruiter pending alerts — WhatsApp
![S27](screens/png/F27-WA-recruiter-alert.png)
- 10:00 list of pending (name, what's pending, days, ⚠️ not replying) + call buttons + open app; 17:00 update with who finished; month-end close note.
- Stories: US-505, 508.

#### S28 · Manager roll-up — WhatsApp
![S28](screens/png/F28-WA-manager-rollup.png)
- Per-recruiter pending / not replying; joined today; totals; buttons dashboard / call.
- Stories: US-506.

#### S29 · Onboarding dashboard — agency web · `/` (Onboarding tab)
![S29](screens/png/F29-OM-dashboard.png)
- KPI tiles (started, confirmed, pending, not replying, avg time to confirm); funnel bars by stage; by-client table; "Not replying · will close at month end" table; filters company/client/recruiter/month.
- Stories: US-507, 508.

#### S30 · Payslip — WhatsApp
![S30](screens/png/F30-WA-payslip.png)
- `payslip` template: month, employee code, PDF, gross/deductions/net line, listen / ask a question / all fine.
- Stories: US-510.

#### S31 · Payslip upload & matching — agency web · `/payslips`
![S31](screens/png/F31-OM-payslips.png)
- "Upload PDFs or zip"; per-client table (payslip day, uploaded, matched, check chip, WhatsApp send status); unmatched list with problem and fix action (Pick worker / Use suggested code).
- Stories: US-509.

#### S32 · Change request — WhatsApp
![S32](screens/png/F32-WA-change-request.png)
- Menu → change details → field → new bank details → ₹1 check → "📨 अनुरोध भेजा: CR-0031 … तब तक सैलरी पुराने खाते में".
- Stories: US-601.

#### S33 · Change requests — agency web · `/change-requests`
![S33](screens/png/F33-OM-change-requests.png)
- Queue (request, step 1, step 2, asked); detail: version 1 vs requested version 2 table, check result, history; Approve (make version 2) / Reject.
- Stories: US-602, 603.

#### S34 · Change result — WhatsApp
![S34](screens/png/F34-WA-change-result.png)
- Approved: new bank, effective from next payroll month. Rejected example: reason + talk to OM.
- Stories: US-604.

### 13.3 Client HR portal (no mock-ups yet — build with the agency web components)

Route prefix `/client`. Header shows the client name (e.g. "Apex Auto Parts · via OM Group"); tabs **Joiners · Workers · Exports · Settings**. English + Hindi.

- **C01 · Joiners in progress** (`/client/joiners`): table of this client's open records: name, recruiter, current stage in plain words, expected joining date, status chip. No personal details beyond name until confirmed. Counter tiles: in progress, confirmed this month.
- **C02 · Workers** (`/client/workers`): confirmed workers: employee code, name, joining date, position, UAN, ESIC number (highlighted when blank), confirmed on; filter by month; search by name/code.
- **C03 · Worker detail** (`/client/workers/:id`): read-only details (father, DOB, PAN masked, bank last 4 + IFSC, nominee, family, existing ESIC IP number as stated, signed forms PDF download); editable **UAN** (12 digits) and **ESIC number** (10 digits) with Save; change history.
- **C04 · Exports** (`/client/exports`): download Excel per month: one row per confirmed worker with employee code, name, joining date, father, DOB, gender, PAN (masked), bank name, IFSC, account last 4, nominee name/relation/DOB, family count, ESIC IP (stated), UAN, ESIC number, confirmed on.
- **C05 · Settings** (`/client/settings`): who at the client gets "joining confirmed", "record changed" and monthly export emails.

### 13.4 Queries (agency web, `/queries`, no mock-up)

Queue of worker queries (from the WhatsApp menu "OM से बात करें" and payslip "सवाल पूछें"): worker, client, topic, waiting time, status; detail with the worker's message (text or voice transcript), assign, reply (sent to the worker on WhatsApp inside the 24 h window, or as a template outside it), close. SLA timer: first reply within 1 working day.

#### Screens without mock-ups (build with the same components)
- **Record page** (US-706): timeline of every step/message, documents, forms, approvals, versions, review cases, change requests; actions reset step / reassign / close. Reuse S16 + S20 layouts.
- **Users & roles** (US-108): table + invite drawer (roles, client scope, 2FA status).
- **Audit log** (US-705): filterable table.
- **Platform area** (agencies, WhatsApp numbers, health/status page) (US-707, section 5).
- **Recruiter Alerts tab**: list of the same items as the WhatsApp alerts.
- **WhatsApp simulator** (section 12.9).
- **Client HR portal** (section 13.3) and **Queries** (section 13.4).

---

## 14. User stories and acceptance criteria

Priority: **M** = must for pilot, **S** = should. Every worker-facing text exists in hi, or, bn, en.

### E1 · Setup and access (S01–S04)

**US-101 Staff sign-in with mobile OTP** · M · S01
- Registered mobile → 6-digit code by WhatsApp and SMS; unregistered → "This number isn't set up. Ask your admin." (no enumeration leak).
- Code valid 5 min; 5 wrong → lock 15 min; resend after 30 s.
- Admin, payroll and approvers must pass TOTP after OTP.
- Session: 30 min idle, 12 h absolute. Sign-ins and failures audited. Hindi/English toggle remembered.

**US-102 Manage companies and clients** · M · S02
- Hierarchy panel; client table columns as S02; create/edit/deactivate (deactivated client rejects new JOINs, open records continue).
- Code prefix unique per agency, immutable after first issue. Search; paginate 50.

**US-103 Control panel — documents** · M · S03
- 7 types; Aadhaar and bank always on; 2–4 required else error; drag reorder (Aadhaar stays first); marksheets carry "year and %".
- Changes apply to records that haven't reached that item; banner "Applies to new joiners from the next message".

**US-104 Control panel — forms & consent method** · M · S03
- Each linked form: OTP / drawn signature / Aadhaar eSign (default OTP); add/remove/reorder forms; new template versions don't affect accepted records.

**US-105 Control panel — pay, people, codes** · M · S03
- Salary structure toggle, payslip day 1–28, month-end day, 1–5 validated HR emails, payroll head, step-1 approver ≠ step-2 approver, Client HR users (invite by mobile), Google Sheet on/off, prefix + next number (read-only after first issue). Save blocked until valid; inline errors.

**US-106 Recruiters and managers** · M · S04
- Add (name, mobile, clients, manager) → WhatsApp invite with app link; table as S04; deactivating moves open records to the manager.

**US-107 Recruiter QR codes** · M · S03, S04
- One QR per (recruiter, client) → `wa.me/<number>?text=JOIN%20<prefix>-<short>`; A5 poster PDF hi+en; copy link; regenerate invalidates old ("This code has changed…").

**US-108 Users and roles** · M
- Roles per section 3 (admin, hr, approver, payroll, recruiter + manages-team switch, client_hr); multiple roles; client scope; Client HR tied to one client; server-side checks; changes take effect next request; audited.

### E2 · Joining (S05–S08)

**US-201 Worker starts by QR or message** · M · S05
- Valid `JOIN` → record for client+recruiter; unknown code → polite reply. Reply within 5 s with language list; then mode; then client/recruiter confirmation ("No" → close + notify recruiter).

**US-202 Data-use consent** · M · S05, S07
- Before any document: consent text + 30–60 s audio (purpose, what's kept, Aadhaar images not stored, how to withdraw). Agree / No / More info. "No" → close `consent_declined`, notify recruiter. ConsentRecord stores text version, choice, number, time.

**US-203 Recruiter adds a worker** · M · S06
- Client (own only), 10-digit Indian mobile, name, language. Existing open record for that client → show it. "Send code" → `assist_otp` → waiting screen.

**US-204 Worker confirms with OTP** · M · S07
- Template names recruiter, client, location; code; don't share. Only same number + right code; rule 10.2.2. On match: thanks + language/mode; recruiter screen updates ≤ 5 s.

**US-205 Recruiter waits, locked** · M · S08
- Countdown 15:00, number masked, no worker data entry possible. States waiting/matched/expired/locked. Resend after 60 s max 3; wrong number → back.

**US-206 Voice consent (no phone)** · **[After pilot]** · S08, S16
- Script in worker's language; record 5–60 s; record → `consent_pending_review`; messages via recruiter phone tagged assisted; HR must accept before approval.

**US-207 Resume where he left off** · M
- Any message resumes current step, repeats only current question. No "start again" for worker; HR can reset a step.

### E3 · Documents and checks (S09–S17)

**US-301 Ask documents one at a time** · M · S09 — numbered list of required items, then item 1 only; each ask says which side, with example image; accepts images ≤ 16 MB, PDF ≤ 10 MB; else "Please send a photo of the card."

**US-302 Read Aadhaar from QR** · M · S09 — decode in memory, verify UIDAI signature, extract name/DOB/gender/address/last 4; read-back card; discard photo immediately; never store payload; verification failure → US-303 path; tell worker image and number aren't saved.

**US-303 e-Aadhaar PDF fallback** · M · S12 — after 2 failed reads: instructions + 30 s audio, "How to download" / "Get recruiter's help"; PDF → password → decrypt in memory, verify signature, extract, read back; 3 failed PDF attempts → `aadhaar_unverified` case.

**US-304 Correct a read field** · M · S09, S10 — "Something's wrong" lists fields; new value read back; stored as worker-stated and highlighted for approvers; Aadhaar name/DOB not correctable by chat.

**US-305 PAN** · M · S10 — OCR name, PAN, DOB; validate `[A-Z]{5}[0-9]{4}[A-Z]`; read back masked; weak name match vs Aadhaar flagged (not blocking); 3 unreadable → case; worker moves on.

**US-306 Marksheet with year and %** · M · S11 — after photo ask year (1970–current) and % (33–100 or grade); read back "2014 · 58% · UP Board".

**US-307 Missing fields** · M · S13 — "1/3" father's name; nominee relation (buttons) + name + DOB; ESIC family (none or ≤ 6 members); existing ESIC IP number if the worker has one (10 digits, read back, not verified); voice answers read back; known fields never asked.

**US-308 Bank details and check** · M · S14 — parse account, IFSC, name in any order (else ask each); validate IFSC & show branch; "checking" ≤ 3 s, result ≤ 60 s or "we'll message you"; pass shows bank holder name & match; full number never shown again (last 4 only).

**US-309 Bank name mismatch** · M · S15 — first: show both names, ask to re-type; second: "OM will check today", flow continues, case opens.

**US-310 Review cases** · M · S16 — queue oldest first with filters; bank mismatch detail + 3 actions (notes required for first two); unreadable doc: photos + type fields (go back to worker to confirm); voice consent: play + accept/reject with reason; each decision moves record, messages worker, audited; SLA timer 4 working hours.

**US-311 Partner bank** · M · S17 — button on bank step; explanation + Open account / Later; tracked link; bank item "waiting for partner bank"; typed new account → US-308; reminder after 24 h.

**US-312 Unreadable photo tips** · M · S15 — tips (light, whole card, still, no glare) + audio; after 3 tries item pending + case; continue with next item.

### E4 · Paperwork, approval, confirmation (S18–S23)

**US-401 Send joining forms** · M · S18 — when all items verified: client's forms in order as merged PDFs with summary + audio; pilot forms: appointment letter, PF Form 11, ESIC declaration, company rules; button per method.

**US-402 Accept with OTP** · M · S18 — "Accept" → 6-digit code; reply within 10 min from same number; store form id/version, method, OTP hash, time, message ids; append acceptance certificate page (name, masked number, time, method, form SHA-256); summary of accepted forms.

**US-403 Drawn signature** · M · S19 — single-use link, 24 h expiry, token never logged; page per S19; submit needs ≥ 20 points + tick; stamp signature on PDF; success page + bot confirms; < 300 KB; Android Chrome 80+.

**US-404 Aadhaar eSign** · **[After pilot]** · S19 — hand-off to ESP; signed PDF stored; fail/cancel → "Try again" / "Get recruiter's help".

**US-405 Approvals** · M · S20 — queue + "waiting for me"; detail with all checks, worker-stated highlights, documents & signed forms; one-click approve with confirm; step 2 ≠ step 1 user; digests at 10:00 & 15:00.

**US-406 Send back** · M · S20 — exactly one field + note ≤ 200; worker gets `sent_back` template + only that question; after fix → step 1.

**US-407 Worker summary** · M · S21 — after step 2: name, father, DOB, mobile, bank name + last 4, nominee, client & location, joining date; "All correct" / "Something's wrong"; note both approvers approved.

**US-408 Fix one field** · M · S22 — field list; new value read back; short summary again; bank/name/DOB → approvals restart (bank re-checked).

**US-409 Confirmation email** · M · S23 — within 2 min to client HR + payroll head; subject/body/attachment per S23; masked fields; never Aadhaar image/number; bounce → alert HR.

### E5 · After onboarding (S24–S31)

**US-501 Employee code & onboarded message** · M · S24 — issue code (rule 14); congratulations + code; reporting info (client default, HR override); salary structure PDF if enabled; payslip day; background checks note.

**US-502 Recruiter's recruits** · M · S25 — counters; groups needs-you / waiting-on-OM / confirmed; row: name, client, step in plain words, chip, days since reply; Call opens dialer; no sensitive fields.

**US-503 Position and salary** · S · S25 — optional on confirmed; salary ₹5,000–1,00,000; writes to sheet; editable 7 days then HR only.

**US-504 Joining sheet (optional per client)** · S · S26 — only for clients with `googleSheetEnabled`; spreadsheet per company, tab per client created with the client; columns per S26; append ≤ 2 min after confirm; update on approved CR; never delete; protected ranges except UAN/ESIC; retries 24 h, alert after 3 failures.

**US-505 Recruiter alerts** · M · S27 — 10:00 & 17:00; ≤ 10 workers + "and N more"; quick replies call top two / open app; 17:00 shows finished since 10:00; none if nothing pending.

**US-506 Manager roll-up** · M · S28 — per recruiter pending & not replying, totals, longest-silent worker; buttons dashboard / call.

**US-507 Dashboard** · M · S29 — KPIs, funnel, by-client table, closing-at-month-end list; filters; refresh ≤ 15 min; CSV export (admin, payroll).

**US-508 Month-end auto-close** · M — 23:59 client month-end: close not-replying non-confirmed records `no_reply_month_end`; worker told he can start again; recruiter told.

**US-509 Payslip upload & matching** · M · S31 — PDFs or zip (≤ 500 files, 200 MB) per client & month; match by code in filename else PDF text; unmatched with reason + 1-char-distance suggestion; fix or remove; never send unmatched; status per client.

**US-510 Worker payslip** · M · S30 — template at 09:00 on payslip day with month, code, PDF, net pay line if parsable; listen / ask a question (creates Query for HR) / all fine; delivery status; 3 retries over 24 h; failures listed for payroll.

### E6 · Changes (S32–S34)

**US-601 Request a change** · M · S32 — menu → bank / mobile / address / nominee (name & DOB not changeable); bank → penny-drop first; mobile → OTP on new number; creates `CR-NNNN`; old details stay in use.

**US-602 Two approvals** · M · S33 — queue; detail old vs new, checks, history; step 1 the client's step-1 approver, step 2 payroll; reject needs reason shown to worker.

**US-603 Versioned record** · M · S33 — approval writes version N+1; history read-only with approver; "Record changed: <code>" email (masked old/new); sheet row updates.

**US-604 Worker told outcome** · M · S34 — approved: what changed + effective payroll month; rejected: reason + talk to OM.

### E7 · Platform and cross-cutting

**US-701 Languages** · M — hi, or, bn, en for workers; staff UI en + hi; catalogs, no hard-coded strings; fallback hi → en with log.
**US-702 Voice notes** · M — accepted wherever text is; transcript read back; > 2 min refused; STT failure → ask to type or retry.
**US-703 Worker menu** · M — list: continue joining, change details (after confirm), payslip, talk to OM, withdraw consent; "talk to OM" creates Query.
**US-704 Withdraw consent** · M — rule 10.2.22.
**US-705 Audit log** · M — append-only; all creates, sensitive reads, changes, approvals, decisions, exports, sign-ins, role changes; actor, time, IP, masked before/after; searchable.
**US-706 Record page** · S — section 13.2.
**US-707 Health & alerts** · M — vendor retries; 3 failures in 15 min → alert admin + Vishal; status page with last success per integration.
**US-708 WhatsApp simulator** · M (dev) — section 12.9.
**US-709 Multi-agency readiness** · M — section 5 rules; tests prove agency A cannot read agency B's data through any endpoint.

### E8 · Client HR portal (section 13.3)

**US-801 Client HR sign-in** · M — invited by agency admin from the control panel; mobile OTP sign-in; lands on Joiners; sees only their client; every view of personal details audited.
**US-802 Joiners in progress** · M · C01 — open records of their client with name, recruiter, plain-words stage, expected joining date, status; no other personal data before confirmation.
**US-803 Confirmed workers** · M · C02 — list with filters and search; blank UAN/ESIC highlighted.
**US-804 Worker detail and UAN/ESIC entry** · M · C03 — read-only details per section 13.3; UAN 12 digits, ESIC number 10 digits validated; save writes audit entry, updates record (not a new version) and the sheet if enabled; agency HR sees who filled it.
**US-805 Monthly Excel** · M · C04 — `.xlsx` per month with the columns in 13.3; masked PAN, account last 4 only; download audited.
**US-806 Notification emails** · S · C05 — client HR manages recipients for confirmed / changed / monthly export emails; monthly export email on the 1st with the previous month's Excel attached (if chosen).

### E9 · HR tools

**US-901 Queries** · M · 13.4 — worker menu "talk to OM" and payslip "ask a question" create a Query; HR list, assign, reply (WhatsApp), close; worker told when it's closed; SLA timer.
**US-902 Agency Excel export** · M — same export as US-805 for any client and month, plus an all-clients sheet per company; available to admin, hr, payroll.

---

## 15. Scheduled jobs (pg-boss, IST)

| Job | Schedule | Action |
|---|---|---|
| `alerts.recruiter` | 10:00, 17:00 daily | `recruiter_pending` per recruiter with pending records |
| `alerts.manager` | 10:00, 17:00 daily | `manager_rollup` |
| `alerts.approver` | 10:00, 15:00 Mon–Sat | `approver_digest` |
| `reminders.worker` | every 15 min | due 4/24/72 h reminders within 08:00–21:00; set not replying at 72 h |
| `quiet.release` | 08:00 daily | release queued overnight messages |
| `records.monthEndClose` | every hour; acts at 23:59 per client month-end | auto-close |
| `payslips.send` | every 15 min; acts at 09:00 on client payslip day | send matched payslips |
| `payslips.retry` | every 2 h for 24 h | retry failed sends |
| `sheets.sync` | on event + retry every 10 min | write/update rows; alert after 3 failures |
| `purge.photos` | hourly | delete document photos 24 h after confirm unless case open |
| `purge.data` | 02:00 daily | retention deletions (section 9.4) |
| `outbox.dispatch` | continuous | send messages/emails from Outbox with idempotency keys |

All jobs idempotent, log outcome, and are runnable manually from the platform area in staging.

### 15.1 Emails

| Email | To | Trigger |
|---|---|---|
| Joining confirmed | Client HR emails + payroll head | Record confirmed |
| Record changed | Client HR emails + payroll head | CR approved |
| Integration alert | Agency admin + platform admin | 3 vendor failures in 15 min |
| Email bounce | HR reviewer | Confirmation/change email bounced |

---

## 16. Non-functional requirements

### 16.1 Security & privacy
- Data and hosting in **India** (Utho India region; vendors in India or under an accepted DPA).
- Built to the **Digital Personal Data Protection Act, 2023**: consent first, purpose limitation, withdrawal, scheduled deletion. Consent text approved by counsel before real data.
- TLS 1.2+; AES-256 at rest (DB, storage, backups); column encryption for 🔒 fields; keys outside the repo.
- Aadhaar rules (section 9.3). A CI check greps for logging on the `aadhaar` package paths; code review must confirm.
- Server-side RBAC + tenancy on every endpoint, each covered by an automated permission test.
- OWASP Top 10 review before go-live; external penetration test before > 100 workers.
- Staff sessions 30 min idle / 12 h absolute; 2FA for admin, payroll and approvers. Client HR: OTP only, 30 min idle.
- Tokens (QR, signing, OTP) random ≥ 128 bits, single purpose, expiring; only hashes stored.
- Rate limits: auth 5/min/IP+mobile; webhook signature required; recruiter OTP sends 10/hour/recruiter.

### 16.2 Performance & reliability

| Measure | Target |
|---|---|
| Bot reply (excluding vendor checks) | p95 ≤ 3 s |
| Aadhaar QR read-back | p95 ≤ 10 s |
| Penny-drop result | p90 ≤ 60 s |
| Web page load | p95 ≤ 2 s on 10 Mbps |
| Pilot volume | 300 joiners/day, 50 concurrent conversations, 5,000 workers on payslips |
| Uptime | 99.5% monthly |
| Backups | Daily full + 7-day PITR; restore tested before go-live |
| RPO / RTO | 1 h / 4 h |

### 16.3 Usability & accessibility
- Worker flow completable by buttons and voice; usability test with 5 real blue-collar users before go-live.
- Recruiter app one-handed on 5.5" Android, works on 3G, Hindi UI.
- Web: keyboard accessible, WCAG 2.1 AA contrast, latest two Chrome/Edge.

### 16.4 Observability
- `pino` JSON logs with `recordId`/`agencyId`, **no personal data**, 30-day retention.
- Metrics: messages in/out, step durations, vendor errors, job runs. Alerts to agency admin and platform admin (Vishal).

---

## 17. Privacy checklist (must pass before production)

- [ ] No Aadhaar image/number/QR payload in DB, storage, logs, queue payloads, Sentry events, test fixtures.
- [ ] e-Aadhaar PDF/password never persisted.
- [ ] Document photos purged 24 h after confirmation.
- [ ] Full account numbers never in emails, sheet, messages, logs.
- [ ] OTPs and tokens stored as hashes only.
- [ ] Consent text versioned and approved by counsel; ConsentRecord written for every consent.
- [ ] Withdrawal flow tested.
- [ ] Cross-agency access tests pass.
- [ ] Audit log covers sensitive reads.

---

## 18. Testing

| Level | What |
|---|---|
| Unit (Vitest) | State machine transitions, every rule in 10.2, name-match scorer, bank parser, IFSC validation, PAN regex, code issuance, payslip matcher, message catalog completeness (all keys in 4 languages) |
| Integration | API + Postgres (RLS on): permissions matrix, tenancy isolation, outbox, jobs with fake clock |
| Bot e2e | Scripted conversations through the simulator adapter: happy path self route, assisted route, Aadhaar QR fail → PDF, unreadable PAN → case, bank mismatch ×2 → case → accept, no bank → partner, each form method, send-back, summary fix (minor & bank), month-end close, payslip, change request approve/reject |
| Web e2e (Playwright) | S01–S04, S16, S20, S29, S31, S33; recruiter S06, S08, S25; Client HR C01–C05 (incl. proof that Client HR of CLI01 cannot see CLI02); queries |
| Load | 50 concurrent simulated workers for 30 min |
| Security | Dependency audit, OWASP ZAP baseline on staging, pen test before scale |

Fakes (section 7) make every vendor outcome reproducible.

---

## 19. Configuration, deployment, seed data

### 19.1 Environment variables (sketch)

```
NODE_ENV, APP_BASE_URL, SIGN_BASE_URL, DATABASE_URL, ENC_KEYS (json: {v1: base64}), ENC_KEY_CURRENT=v1,
SESSION_SECRET, WA_PROVIDER=simulator|cloud_api, WA_APP_SECRET, WA_VERIFY_TOKEN, WA_GRAPH_VERSION,
PENNYDROP_PROVIDER, PENNYDROP_*; OCR_PROVIDER, OCR_*; STT_PROVIDER, STT_*; ESIGN_PROVIDER, ESIGN_*;
SHEETS_PROVIDER=fake|google, GOOGLE_SERVICE_ACCOUNT_JSON; EMAIL_PROVIDER, EMAIL_FROM, EMAIL_*;
SMS_PROVIDER, SMS_*; STORAGE_PROVIDER=local|s3, S3_ENDPOINT, S3_BUCKET, S3_KEY, S3_SECRET;
UIDAI_CERT_PEM; TZ=Asia/Kolkata; SENTRY_DSN
```

Per-agency WhatsApp credentials live in `WhatsAppNumber` (encrypted), not env.

### 19.2 Deployment
- Dev: Antigravity on the developer's machine, local Postgres (Docker), simulator on.
- Staging: small Utho VM + small managed Postgres, simulator on, vendor sandboxes, Meta test number.
- Production: Docker images for `api`, `worker`, `web` (static, served by Caddy), `sign` (static) on Utho India; Utho managed PostgreSQL; Utho object storage; Caddy for TLS and routing; GitHub Actions builds and deploys on tagged releases; migrations run as a release step; daily backups verified.

### 19.3 Seed data (from the mock-ups)
- Agency **OM Group**; companies OM Staffing Services, OM Facility Services, OM Industrial Manpower.
- Clients: Apex Auto Parts, Chakan (CLI01, payslip 7th; docs Aadhaar, PAN, 10th, Bank; appointment letter OTP, PF Form 11 drawn signature, ESIC OTP, company rules OTP; step-1 approver Ravi Singh, step-2 approver Anita Sharma, Client HR user Kavya Rao (`kavya@apexautoparts.example`), payroll head Neha Gupta, HR `hr@apexautoparts.example`, next code 0147); Kaveri Textiles, Tiruppur (CLI02, 5th, drawn signature; Aadhaar eSign once available); Nova Foods, Sri City (CLI03, 10th); Sundaram Packaging, Hosur (CLI04, 7th, drawn signature); Delta Warehousing, Bhiwandi (CLI05, 1st).
- Recruiters: Manoj Sharma (MS; CLI01, CLI05; manager Priya Nair), Sameer Khan, Lakshmi R (manager Arun Pillai), Deepak Verma, Irfan Ali (invited).
- Workers at various stages: Sunil Yadav (confirmed CLI01-0147), Arjun Patel (awaiting approval), Rakesh Paswan (Aadhaar unverified), Gopal Das (not replying 6 days), Bablu Maurya (unreadable marksheet), Meena Kumari, Raju Gond (sent back), Pooja Sahu, Imran Shaikh, Bhola Ram, Arvind Kumar.
- Change requests CR-0029 (rejected), CR-0030 (approved), CR-0031 (pending payroll).
- All phone numbers in seed use a reserved test range; all emails use `.example`.

---

## 20. Build order (milestones)

Coding starts **28 Dec 2026**; project close **28 Feb 2027**. One-week milestones; each ends demoable on staging with seed data.

| Week | Dates | Milestone |
|---|---|---|
| 1 | 28 Dec–3 Jan | **Aadhaar secure-QR spike** (section 7.2); monorepo, CI, Prisma schema + RLS + tenancy guard; auth (OTP + TOTP), roles, audit log; adapters with fakes; **WhatsApp simulator**; templates drafted (submit once OM's Meta verification is done) |
| 2 | 4–10 Jan | Setup screens S01–S04 (incl. approvers & Client HR invites in S03); conversation engine; E2 joining (self, assisted OTP, consent); recruiter S06/S08; Aadhaar QR read-back + e-Aadhaar fallback |
| 3 | 11–17 Jan | Rest of E3 (PAN, marksheet, missing fields incl. ESIC IP, bank + penny-drop + name match, partner bank); review queue S16; Meta test-number checks |
| 4 | 18–24 Jan | E4: forms + PDF merge, OTP acceptance, signing page S19, approvals S20, send-back, summary & fix |
| 5 | 25–31 Jan | Confirmation: code issuance, email S23, onboarded message, recruiter list S25, worker menu, record page; **Client HR portal C01–C05**; Excel exports; optional Google Sheet |
| 6 | 1–7 Feb | Alerts & roll-ups (S27/S28), dashboard S29, reminders, month-end close; change requests S32–S34; **queries** |
| 7 | 8–14 Feb | Payslips (S30/S31); withdraw consent; purges; security review; load test; **UAT with OM** on staging |
| 8 | 15–21 Feb | Production on Utho with OM's WhatsApp number; **pilot go-live with one client** |
| 9 | 22–28 Feb | Pilot fixes, second client, runbook and handover; project close 28 Feb 2027 |

Pilot go-live moves from the week of 8 Feb to the week of 15 Feb because coding starts on 28 Dec. After pilot: voice consent, Aadhaar eSign, ESIC verification (if decided), factory features of later phases.

Note: the Phase-1 scope freeze mentioned a staffing-partner date of 31 Dec 2026; that is not achievable for live onboarding — confirm with Ravi what (if anything) must be shown by then (e.g. a simulator demo).

## 21. Assumptions and open items

### 21.1 Assumptions built in (make each switchable by configuration)

| Topic | Built as | Alternative |
|---|---|---|
| Aadhaar data kept | Name, DOB, gender, address, last 4 (sheet v6), pending counsel | Verified yes/no only (`AADHAAR_RETENTION=fields|flag_only`) |
| Form consent | 3 methods per client per form | Single "reply YES" for all |
| Sheet editing | Agency edits all; client HR fills blank columns on own tab | Client HR read-only |
| Salary before new account opens | Held until verified | Agency-defined alternative |
| PF/ESIC messages | Not in Phase 1; salary structure if enabled | Add later |
| ESIC | Collect nominee, family, existing IP number; Client HR fills ESIC number | Verify ESIC number via a service |
| Google Sheet | Optional per client (`googleSheetEnabled`); portal is primary | Sheet for every client |
| Languages | hi, or, bn, en | Add per client |

### 21.2 Open items (owner)

- [ ] Vendors: penny-drop, OCR, STT, eSign, email, SMS (Vishal)
- [ ] Meta Business verification for OM + WhatsApp number + display name "OM Group · Workforce"; template approval (Vishal, after Om returns 28 Dec)
- [ ] Partner bank and who pays (OM)
- [ ] Counsel approval: consent text, forms, retention (OM)
- [ ] Final form templates in 4 languages with audio (OM + agency team)
- [ ] Utho production setup, domain, SSL, backups (Vishal)
- [ ] Pilot client and its control-panel values (OM)
- [ ] Confirm success targets (OM)
- [ ] Meta Tech Provider registration (only when a second agency joins)
- [ ] ESIC number verification: whether, and through which service (OM / Ravi)
- [ ] Consent text to include sharing with the client company (OM counsel)
- [ ] Confirm what must be shown by 31 Dec (Ravi)

---

## 22. Cost reference (for planning; vendor quotes pending)

Approximate, excluding GST and development fees, for ~1,000 joiners/month and 5,000 workers on payslips:

| Item | Approx. |
|---|---|
| Fixed infrastructure (Utho app server, managed Postgres, storage, staging server) | ₹12,000–16,000 / month |
| Per joiner: WhatsApp business-initiated messages (~8 × ~₹0.115), penny-drop (~₹3–4), speech-to-text (~₹3), PAN OCR (~₹1–3); Aadhaar QR in-house (₹0) | ₹8–12 per joiner |
| Aadhaar eSign where a client requires it | +₹12–25 per signed form |
| Monthly per worker after joining (payslip template) | ~₹0.12 |
| Example pilot month | ≈ ₹25,000 + GST |

Meta pricing notes: per-message pricing since July 2025; service (non-template) messages and utility templates inside an open customer-service window are free per Meta's pricing page; verify current rates and any changes with Meta before go-live.

---

## 23. Files in this package

```
SPEC.md                         this document
screens/png/F01…F34-*.png       approved screen images (2× resolution)
screens/html/F01…F34-*.dc.html  HTML mock-ups (open in Chrome; exact copy, colours, spacing)
screens/flow/onboarding-flow.html   approved end-to-end flowchart (open in a browser)
screens/flow/record-states.png      record state diagram
screens/index.html              all screens in order on one page (open in a browser)
```
