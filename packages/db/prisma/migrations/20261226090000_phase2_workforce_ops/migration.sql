-- Phase 2 Workforce Operations + Aadhaar eSign Webhook Lookup RLS Policy

CREATE TABLE "attendance_logs" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "work_date" TEXT NOT NULL,
    "shift" TEXT NOT NULL DEFAULT 'general',
    "check_in_at" TIMESTAMP(3),
    "check_out_at" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'present',
    "source" TEXT NOT NULL DEFAULT 'whatsapp',
    "location_text" TEXT,
    "verified_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "attendance_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "leave_requests" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "from_date" TEXT NOT NULL,
    "to_date" TEXT NOT NULL,
    "leave_type" TEXT NOT NULL DEFAULT 'casual',
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "leave_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "grievance_cases" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT,
    "client_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "ticket_number" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "is_posh" BOOLEAN NOT NULL DEFAULT false,
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assignee_id" TEXT,
    "resolution_note" TEXT,
    "sla_due_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "grievance_cases_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "check_in_surveys" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "worker_id" TEXT NOT NULL,
    "milestone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sent',
    "rating" INTEGER,
    "safety_score" INTEGER,
    "feedback" TEXT,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" TEXT NOT NULL DEFAULT 'system',

    CONSTRAINT "check_in_surveys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attendance_logs_record_id_work_date_key" ON "attendance_logs"("record_id", "work_date");
CREATE INDEX "attendance_logs_agency_id_client_id_work_date_idx" ON "attendance_logs"("agency_id", "client_id", "work_date");

CREATE INDEX "leave_requests_agency_id_client_id_status_idx" ON "leave_requests"("agency_id", "client_id", "status");

CREATE UNIQUE INDEX "grievance_cases_agency_id_ticket_number_key" ON "grievance_cases"("agency_id", "ticket_number");
CREATE INDEX "grievance_cases_agency_id_status_is_posh_idx" ON "grievance_cases"("agency_id", "status", "is_posh");

CREATE UNIQUE INDEX "check_in_surveys_record_id_milestone_key" ON "check_in_surveys"("record_id", "milestone");
CREATE INDEX "check_in_surveys_agency_id_client_id_milestone_idx" ON "check_in_surveys"("agency_id", "client_id", "milestone");

ALTER TABLE "attendance_logs" ADD CONSTRAINT "attendance_logs_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_logs" ADD CONSTRAINT "attendance_logs_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attendance_logs" ADD CONSTRAINT "attendance_logs_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "grievance_cases" ADD CONSTRAINT "grievance_cases_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "grievance_cases" ADD CONSTRAINT "grievance_cases_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "grievance_cases" ADD CONSTRAINT "grievance_cases_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "check_in_surveys" ADD CONSTRAINT "check_in_surveys_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "onboarding_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "check_in_surveys" ADD CONSTRAINT "check_in_surveys_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "check_in_surveys" ADD CONSTRAINT "check_in_surveys_worker_id_fkey" FOREIGN KEY ("worker_id") REFERENCES "workers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Enforce strict agency RLS on all 4 Phase 2 tables (no platform_bypass; worker data stays tenant-isolated)
ALTER TABLE "attendance_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "attendance_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "agency_isolation" ON "attendance_logs"
  USING ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''))
  WITH CHECK ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''));

ALTER TABLE "leave_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "agency_isolation" ON "leave_requests"
  USING ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''))
  WITH CHECK ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''));

ALTER TABLE "grievance_cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "grievance_cases" FORCE ROW LEVEL SECURITY;
CREATE POLICY "agency_isolation" ON "grievance_cases"
  USING ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''))
  WITH CHECK ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''));

ALTER TABLE "check_in_surveys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "check_in_surveys" FORCE ROW LEVEL SECURITY;
CREATE POLICY "agency_isolation" ON "check_in_surveys"
  USING ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''))
  WITH CHECK ("agency_id" = NULLIF(current_setting('app.agency_id', true), ''));

-- Narrow SELECT policy on form_acceptances so ESP eSign webhooks can resolve agency_id by esign_txn_id safely
CREATE POLICY "form_acceptance_esign_lookup" ON "form_acceptances"
  FOR SELECT
  USING ("esign_txn_id" IS NOT NULL AND "esign_txn_id" = NULLIF(current_setting('app.esign_txn_id', true), ''));

-- Grant runtime role saathi_app access to new tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "attendance_logs", "leave_requests", "grievance_cases", "check_in_surveys" TO saathi_app;
