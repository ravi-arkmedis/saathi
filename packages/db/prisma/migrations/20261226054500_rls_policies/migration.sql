-- Saathi Multi-Agency Row-Level Security (RLS) Policies (SPEC Section 5)
--
-- Two categories of agency-scoped tables:
-- 1) Worker personal-data tables: strictly scoped to `app.agency_id` ONLY.
--    `app.platform_bypass` is intentionally NOT honoured so `platform_admin`
--    can NEVER read worker personal data (SPEC Section 3 & 5).
-- 2) Agency configuration/operational tables: scoped to `app.agency_id`,
--    with explicit audited `app.platform_bypass = 'on'` allowed only for
--    platform administration (e.g. managing WhatsAppNumbers/Agencies).

-- ---------------------------------------------------------------------------
-- 1) Strict Worker Personal-Data Tables (NO platform_bypass)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  strict_tables TEXT[] := ARRAY[
    'worker_agency_links',
    'onboarding_records',
    'personal_details',
    'bank_details',
    'document_items',
    'form_acceptances',
    'approvals',
    'review_cases',
    'consent_records',
    'change_requests',
    'payslips',
    'conversations',
    'signing_links',
    'queries'
  ];
BEGIN
  FOREACH tbl IN ARRAY strict_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS agency_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY agency_isolation_policy ON %I
         USING (agency_id = NULLIF(current_setting(''app.agency_id'', true), ''''))
         WITH CHECK (agency_id = NULLIF(current_setting(''app.agency_id'', true), ''''))',
      tbl
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2) Agency Org & Setup Tables (scoped to app.agency_id; platform_bypass for ops)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  org_tables TEXT[] := ARRAY[
    'companies',
    'clients',
    'client_document_rules',
    'form_templates',
    'client_form_rules',
    'recruiter_clients',
    'client_notification_emails'
  ];
BEGIN
  FOREACH tbl IN ARRAY org_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS agency_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY agency_isolation_policy ON %I
         USING (
           agency_id = NULLIF(current_setting(''app.agency_id'', true), '''')
           OR current_setting(''app.platform_bypass'', true) = ''on''
         )
         WITH CHECK (
           agency_id = NULLIF(current_setting(''app.agency_id'', true), '''')
           OR current_setting(''app.platform_bypass'', true) = ''on''
         )',
      tbl
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3) Ensure non-superuser runtime role `saathi_app` has table & sequence grants
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saathi_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO saathi_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO saathi_app;
  END IF;
END $$;
