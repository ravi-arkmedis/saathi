-- CreateEnum
CREATE TYPE "AgencyStatus" AS ENUM ('active', 'suspended', 'inactive');

-- CreateEnum
CREATE TYPE "WaMode" AS ENUM ('own', 'shared');

-- CreateEnum
CREATE TYPE "Status" AS ENUM ('active', 'invited', 'inactive');

-- CreateEnum
CREATE TYPE "Lang" AS ENUM ('hi', 'or', 'bn', 'en');

-- CreateEnum
CREATE TYPE "ReplyMode" AS ENUM ('voice', 'text');

-- CreateEnum
CREATE TYPE "DocType" AS ENUM ('aadhaar', 'pan', 'marksheet_10', 'marksheet_12', 'bank', 'photo', 'driving_licence');

-- CreateEnum
CREATE TYPE "ConsentMethod" AS ENUM ('otp', 'drawn_signature', 'aadhaar_esign');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('admin', 'hr', 'approver', 'payroll', 'recruiter', 'client_hr', 'platform_admin');

-- CreateEnum
CREATE TYPE "Route" AS ENUM ('self', 'assisted', 'voice_consent');

-- CreateEnum
CREATE TYPE "RecordStatus" AS ENUM ('started', 'identity_confirmed', 'consent_pending_review', 'collecting_documents', 'in_review', 'forms_pending', 'awaiting_approval_1', 'awaiting_approval_2', 'sent_back', 'awaiting_worker_confirmation', 'worker_correcting', 'confirmed', 'closed');

-- CreateEnum
CREATE TYPE "DocStatus" AS ENUM ('asked', 'received', 'read', 'confirmed', 'failed', 'in_review', 'verified', 'skipped');

-- CreateEnum
CREATE TYPE "ReviewType" AS ENUM ('bank_name_mismatch', 'unreadable_document', 'aadhaar_unverified', 'voice_consent');

-- CreateTable
CREATE TABLE "agencies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "legal_name" TEXT NOT NULL,
    "status" "AgencyStatus" NOT NULL DEFAULT 'active',
    "consent_entity_name" TEXT NOT NULL,
    "default_language" "Lang" NOT NULL DEFAULT 'hi',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "agencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_numbers" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "mode" "WaMode" NOT NULL,
    "waba_id" TEXT NOT NULL,
    "phone_number_id" TEXT NOT NULL,
    "display_number" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "access_token" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "whatsapp_numbers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "companies" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "Status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clients" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "code_prefix" TEXT NOT NULL,
    "next_code_number" INTEGER NOT NULL DEFAULT 1,
    "code_prefix_locked" BOOLEAN NOT NULL DEFAULT false,
    "payslip_day" INTEGER NOT NULL,
    "month_end_day" INTEGER NOT NULL DEFAULT 31,
    "client_hr_emails" TEXT[],
    "payroll_head_user_id" TEXT NOT NULL,
    "approver_step1_user_id" TEXT NOT NULL,
    "approver_step2_user_id" TEXT NOT NULL,
    "google_sheet_enabled" BOOLEAN NOT NULL DEFAULT false,
    "salary_structure_enabled" BOOLEAN NOT NULL DEFAULT false,
    "reporting_info" JSONB NOT NULL,
    "sheet_tab_name" TEXT,
    "status" "Status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_document_rules" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "doc_type" "DocType" NOT NULL,
    "required" BOOLEAN NOT NULL,
    "order" INTEGER NOT NULL,
    "extra_questions" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "client_document_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_templates" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "files" JSONB NOT NULL,
    "merge_fields" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "form_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_form_rules" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "form_template_id" TEXT NOT NULL,
    "consent_method" "ConsentMethod" NOT NULL DEFAULT 'otp',
    "order" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "client_form_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "email" TEXT,
    "roles" "Role"[],
    "client_scope" TEXT[],
    "client_id" TEXT,
    "manages_team" BOOLEAN NOT NULL DEFAULT false,
    "manager_id" TEXT,
    "totp_secret" TEXT,
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "status" "Status" NOT NULL DEFAULT 'active',
    "language" "Lang" NOT NULL DEFAULT 'en',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "agency_id" TEXT,
    "token_hash" TEXT NOT NULL,
    "mfa_verified" BOOLEAN NOT NULL DEFAULT false,
    "last_active_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recruiter_clients" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "recruiter_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "short_code" TEXT NOT NULL,
    "qr_token" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "recruiter_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workers" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "language" "Lang",
    "reply_mode" "ReplyMode",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "workers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_agency_links" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "last_inbound_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "worker_agency_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_records" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "recruiter_id" TEXT,
    "route" "Route" NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'started',
    "current_step" TEXT NOT NULL,
    "pending_since" TIMESTAMP(3),
    "employee_code" TEXT,
    "joining_date" TIMESTAMP(3),
    "position" TEXT,
    "monthly_salary" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "confirmed_at" TIMESTAMP(3),
    "closed_reason" TEXT,
    "last_worker_reply_at" TIMESTAMP(3),
    "not_replying_since" TIMESTAMP(3),
    "assisted_via_recruiter_phone" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "onboarding_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "personal_details" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "father_name" TEXT,
    "dob" TEXT,
    "gender" TEXT,
    "address" TEXT,
    "aadhaar_last4" TEXT,
    "aadhaar_verified_at" TIMESTAMP(3),
    "aadhaar_method" TEXT,
    "pan_masked" TEXT,
    "pan_enc" TEXT,
    "pan_name" TEXT,
    "marksheets" JSONB,
    "nominee" TEXT,
    "family" TEXT,
    "esic_ip_number" TEXT,
    "uan" TEXT,
    "esic_number" TEXT,
    "worker_stated_fields" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "personal_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_details" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "account_number" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "ifsc" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "holder_name_typed" TEXT NOT NULL,
    "holder_name_bank" TEXT,
    "pennydrop_status" TEXT NOT NULL,
    "pennydrop_ref" TEXT,
    "match_score" INTEGER,
    "source" TEXT NOT NULL DEFAULT 'own',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "bank_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_items" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "doc_type" "DocType" NOT NULL,
    "order" INTEGER NOT NULL,
    "status" "DocStatus" NOT NULL DEFAULT 'asked',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "extracted" JSONB,
    "photo_key" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "document_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_acceptances" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "form_template_id" TEXT NOT NULL,
    "form_version" INTEGER NOT NULL,
    "method" "ConsentMethod" NOT NULL,
    "otp_hash" TEXT,
    "signature_key" TEXT,
    "esign_txn_id" TEXT,
    "accepted_at" TIMESTAMP(3),
    "ip" TEXT,
    "user_agent" TEXT,
    "signed_pdf_key" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "form_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approvals" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "step" INTEGER NOT NULL,
    "user_id" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "field_to_fix" TEXT,
    "note" TEXT,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_cases" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "type" "ReviewType" NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assignee_id" TEXT,
    "decision" TEXT,
    "note" TEXT,
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "review_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_records" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "text_version" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_requests" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "field_group" TEXT NOT NULL,
    "old_value" TEXT NOT NULL,
    "new_value" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_1',
    "step1_user_id" TEXT,
    "step1_at" TIMESTAMP(3),
    "step2_user_id" TEXT,
    "step2_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "resulting_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payslips" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "file_key" TEXT NOT NULL,
    "parsed_code" TEXT,
    "record_id" TEXT,
    "matchStatus" TEXT NOT NULL DEFAULT 'unmatched',
    "send_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "delivery_status" TEXT,
    "net_pay_text" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "payslips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "record_id" TEXT,
    "number_id" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "step_data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_logs" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "record_id" TEXT,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "template_name" TEXT,
    "wa_message_id" TEXT,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "message_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "purpose" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "resend_count" INTEGER NOT NULL DEFAULT 0,
    "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signing_links" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "form_acceptance_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "signing_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "agency_id" TEXT,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_calls" (
    "id" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "error_code" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queries" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT,
    "worker_id" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assignee_id" TEXT,
    "messages" JSONB NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "queries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "client_notification_emails" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "events" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "client_notification_emails_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_webhook_messages" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_webhook_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_numbers_phone_number_id_key" ON "whatsapp_numbers"("phone_number_id");

-- CreateIndex
CREATE INDEX "whatsapp_numbers_agency_id_idx" ON "whatsapp_numbers"("agency_id");

-- CreateIndex
CREATE INDEX "companies_agency_id_idx" ON "companies"("agency_id");

-- CreateIndex
CREATE INDEX "clients_agency_id_idx" ON "clients"("agency_id");

-- CreateIndex
CREATE INDEX "clients_agency_id_company_id_idx" ON "clients"("agency_id", "company_id");

-- CreateIndex
CREATE UNIQUE INDEX "clients_agency_id_code_prefix_key" ON "clients"("agency_id", "code_prefix");

-- CreateIndex
CREATE INDEX "client_document_rules_agency_id_client_id_idx" ON "client_document_rules"("agency_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_document_rules_client_id_doc_type_key" ON "client_document_rules"("client_id", "doc_type");

-- CreateIndex
CREATE INDEX "form_templates_agency_id_idx" ON "form_templates"("agency_id");

-- CreateIndex
CREATE INDEX "client_form_rules_agency_id_client_id_idx" ON "client_form_rules"("agency_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_form_rules_client_id_form_template_id_key" ON "client_form_rules"("client_id", "form_template_id");

-- CreateIndex
CREATE INDEX "users_mobile_idx" ON "users"("mobile");

-- CreateIndex
CREATE INDEX "users_agency_id_idx" ON "users"("agency_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_agency_id_mobile_key" ON "users"("agency_id", "mobile");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruiter_clients_qr_token_key" ON "recruiter_clients"("qr_token");

-- CreateIndex
CREATE INDEX "recruiter_clients_agency_id_idx" ON "recruiter_clients"("agency_id");

-- CreateIndex
CREATE UNIQUE INDEX "recruiter_clients_agency_id_client_id_short_code_key" ON "recruiter_clients"("agency_id", "client_id", "short_code");

-- CreateIndex
CREATE UNIQUE INDEX "workers_phone_key" ON "workers"("phone");

-- CreateIndex
CREATE INDEX "worker_agency_links_agency_id_idx" ON "worker_agency_links"("agency_id");

-- CreateIndex
CREATE UNIQUE INDEX "worker_agency_links_agency_id_worker_id_key" ON "worker_agency_links"("agency_id", "worker_id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_records_employee_code_key" ON "onboarding_records"("employee_code");

-- CreateIndex
CREATE INDEX "onboarding_records_agency_id_status_idx" ON "onboarding_records"("agency_id", "status");

-- CreateIndex
CREATE INDEX "onboarding_records_agency_id_worker_id_client_id_idx" ON "onboarding_records"("agency_id", "worker_id", "client_id");

-- CreateIndex
CREATE INDEX "onboarding_records_agency_id_client_id_idx" ON "onboarding_records"("agency_id", "client_id");

-- CreateIndex
CREATE INDEX "onboarding_records_agency_id_recruiter_id_idx" ON "onboarding_records"("agency_id", "recruiter_id");

-- CreateIndex
CREATE INDEX "personal_details_agency_id_record_id_idx" ON "personal_details"("agency_id", "record_id");

-- CreateIndex
CREATE UNIQUE INDEX "personal_details_record_id_version_key" ON "personal_details"("record_id", "version");

-- CreateIndex
CREATE INDEX "bank_details_agency_id_record_id_idx" ON "bank_details"("agency_id", "record_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_details_record_id_version_key" ON "bank_details"("record_id", "version");

-- CreateIndex
CREATE INDEX "document_items_agency_id_record_id_idx" ON "document_items"("agency_id", "record_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_items_record_id_doc_type_key" ON "document_items"("record_id", "doc_type");

-- CreateIndex
CREATE INDEX "form_acceptances_agency_id_record_id_idx" ON "form_acceptances"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "approvals_agency_id_record_id_idx" ON "approvals"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "review_cases_agency_id_decided_at_idx" ON "review_cases"("agency_id", "decided_at");

-- CreateIndex
CREATE INDEX "review_cases_agency_id_record_id_idx" ON "review_cases"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "consent_records_agency_id_record_id_idx" ON "consent_records"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "change_requests_agency_id_status_idx" ON "change_requests"("agency_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "change_requests_agency_id_number_key" ON "change_requests"("agency_id", "number");

-- CreateIndex
CREATE INDEX "payslips_agency_id_client_id_month_idx" ON "payslips"("agency_id", "client_id", "month");

-- CreateIndex
CREATE INDEX "conversations_agency_id_idx" ON "conversations"("agency_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_agency_id_worker_id_number_id_key" ON "conversations"("agency_id", "worker_id", "number_id");

-- CreateIndex
CREATE INDEX "message_logs_agency_id_record_id_idx" ON "message_logs"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "message_logs_wa_message_id_idx" ON "message_logs"("wa_message_id");

-- CreateIndex
CREATE INDEX "otp_challenges_purpose_target_idx" ON "otp_challenges"("purpose", "target");

-- CreateIndex
CREATE INDEX "otp_challenges_agency_id_idx" ON "otp_challenges"("agency_id");

-- CreateIndex
CREATE UNIQUE INDEX "signing_links_token_hash_key" ON "signing_links"("token_hash");

-- CreateIndex
CREATE INDEX "signing_links_agency_id_record_id_idx" ON "signing_links"("agency_id", "record_id");

-- CreateIndex
CREATE INDEX "audit_logs_agency_id_at_idx" ON "audit_logs"("agency_id", "at");

-- CreateIndex
CREATE INDEX "audit_logs_agency_id_entity_entity_id_idx" ON "audit_logs"("agency_id", "entity", "entity_id");

-- CreateIndex
CREATE INDEX "integration_calls_adapter_at_idx" ON "integration_calls"("adapter", "at");

-- CreateIndex
CREATE INDEX "queries_agency_id_status_idx" ON "queries"("agency_id", "status");

-- CreateIndex
CREATE INDEX "client_notification_emails_agency_id_client_id_idx" ON "client_notification_emails"("agency_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "client_notification_emails_client_id_email_key" ON "client_notification_emails"("client_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_idempotency_key_key" ON "outbox_events"("idempotency_key");

-- CreateIndex
CREATE INDEX "outbox_events_status_next_attempt_at_idx" ON "outbox_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "outbox_events_agency_id_idx" ON "outbox_events"("agency_id");

-- CreateIndex
CREATE INDEX "processed_webhook_messages_processed_at_idx" ON "processed_webhook_messages"("processed_at");

-- AddForeignKey
ALTER TABLE "whatsapp_numbers" ADD CONSTRAINT "whatsapp_numbers_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "companies" ADD CONSTRAINT "companies_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clients" ADD CONSTRAINT "clients_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_document_rules" ADD CONSTRAINT "client_document_rules_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_templates" ADD CONSTRAINT "form_templates_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_form_rules" ADD CONSTRAINT "client_form_rules_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_form_rules" ADD CONSTRAINT "client_form_rules_form_template_id_fkey" FOREIGN KEY ("form_template_id") REFERENCES "form_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruiter_clients" ADD CONSTRAINT "recruiter_clients_recruiter_id_fkey" FOREIGN KEY ("recruiter_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recruiter_clients" ADD CONSTRAINT "recruiter_clients_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worker_agency_links" ADD CONSTRAINT "worker_agency_links_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "worker_agency_links" ADD CONSTRAINT "worker_agency_links_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_records" ADD CONSTRAINT "onboarding_records_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_records" ADD CONSTRAINT "onboarding_records_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_records" ADD CONSTRAINT "onboarding_records_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "personal_details" ADD CONSTRAINT "personal_details_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_details" ADD CONSTRAINT "bank_details_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_acceptances" ADD CONSTRAINT "form_acceptances_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_cases" ADD CONSTRAINT "review_cases_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_requests" ADD CONSTRAINT "change_requests_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_number_id_fkey" FOREIGN KEY ("number_id") REFERENCES "whatsapp_numbers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signing_links" ADD CONSTRAINT "signing_links_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "queries" ADD CONSTRAINT "queries_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_notification_emails" ADD CONSTRAINT "client_notification_emails_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
