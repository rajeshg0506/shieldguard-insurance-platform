-- Automated defense-in-depth privilege hardening for the non-owner runtime role `sg_app`.
-- Guarded with IF EXISTS so fresh dev/test databases without `sg_app` migrate cleanly.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'sg_app') THEN
    REVOKE CREATE ON SCHEMA public FROM "sg_app";
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog" FROM "sg_app";
    GRANT SELECT, INSERT ON TABLE "AuditLog" TO "sg_app";
  END IF;
END
$$;
