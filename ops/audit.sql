-- Optional dedicated worker on the private DB network. Run as database owner.
\set ON_ERROR_STOP on
\getenv audit_password AUDIT_DB_PASSWORD
BEGIN;
SELECT 'CREATE ROLE fo_audit LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fo_audit')
\gexec
ALTER ROLE fo_audit WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'audit_password';
GRANT USAGE ON SCHEMA public TO fo_audit;
GRANT SELECT ON "AuditLog" TO fo_audit;
GRANT SELECT, INSERT ON "AuditReceipt" TO fo_audit;
GRANT SELECT, INSERT, UPDATE ON "AuditRejection" TO fo_audit;
COMMIT;
