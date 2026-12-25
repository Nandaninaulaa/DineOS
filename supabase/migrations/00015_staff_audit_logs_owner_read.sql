-- Owner-only read access to the tenant's staff audit log ledger.
-- Writers continue to insert through the service-role/RPC paths; this
-- tightens direct SELECT access from OWNER + MANAGER to OWNER only.
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.staff_audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.staff_audit_logs
  FOR SELECT USING (public.has_restaurant_role(restaurant_id, ARRAY['OWNER']::member_role[]));
