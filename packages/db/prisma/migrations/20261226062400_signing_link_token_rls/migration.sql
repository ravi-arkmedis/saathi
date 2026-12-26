-- Allow unauthenticated single-use signing link resolution ONLY when the exact
-- SHA-256 hash of the 192-bit signing token is set in transaction-local
-- `app.signing_token_hash`. Keeps full agency isolation intact on `signing_links`.
DROP POLICY IF EXISTS signing_link_token_lookup ON signing_links;
CREATE POLICY signing_link_token_lookup ON signing_links
  FOR SELECT
  USING (
    token_hash = NULLIF(current_setting('app.signing_token_hash', true), '')
  );
