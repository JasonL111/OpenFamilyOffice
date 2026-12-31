# Deployment and upgrade controls

## Upgrade from the JWT version

Plan a maintenance window. Stop all writers and turn off the old web/API containers before upgrading. Keep the original Compose project name so the same volumes are mounted. Never run the old and new APIs against one database.

1. Take a verified, encrypted backup of PostgreSQL (including role definitions) and the document volume at the same point in time. Record the application revision, keys and restore procedure separately. Rehearse on a private clone. Rollback requires restoring the matching database, document volume, code and secrets together. Never delete volumes to resolve a migration error.
2. Resolve data inconsistencies with the owners. The migration rejects duplicate normalized email addresses, accounts with both member and entity owners, dangling document references and cross-household links. It splits shared instruments and copies their price histories. Review private instrument names, valuations, account currencies and historical records before granting access. Unassigned instruments remain unassigned. Empty account ownership denotes a household account.
3. Keep the existing database name, admin username and password. Reserve fo_runtime and fo_audit as new roles on the dedicated cluster. Use URL-safe alphanumeric identifiers and passwords for Compose. For an existing non-URL-safe password use a separately percent-encoded migration URL in a local override. Set an independent APP_DB_PASSWORD, MFA_KEY, VAULT_KEY, TLS files and WEB_ORIGIN as described in the README. Retire JWT_SECRET, JWT_EXPIRES_IN and the old API DATABASE_URL override. COOKIE_SECURE is always enabled by Compose. Never reuse a seeded demo installation for real data.
4. After validating the restore, build images, start only the backend with `docker compose up -d api` and inspect migration and grants job exit codes. If the security migration fails, check rollback, reconcile invalid records on the private clone, and use Prisma's migration recovery procedure. Do not mark an incomplete migration as applied.
5. All JWT sessions and old invite links are invalid. Confirm every existing privileged identity offline. For each owner and admin run `docker compose exec -T api node dist/auth/bootstrap.js --reset-mfa verified@example.org` on a private terminal and transfer the new TOTP key securely. This replaces any current TOTP key, revokes previous sessions and preserves the password. Treat the command as a privileged break-glass procedure with independent approval. Verify passwords are unique, remove demo credentials and review inactive users.
6. Follow the [vault migration guide](vault.md). Older volumes may be root-owned. Grant only the API user (UID 1000 in the pinned image) access, including read access to legacy files and write access to the directory. Check any user namespace mappings. Do not make the directory world-readable. Keep the original files until recovery tests pass.
7. Start web privately. Verify HTTPS, MFA, logout, suspension, history totals, document grants, scanner updates, audit forwarding and backups. Reissue invitations only to approved, verified recipients. Confirm access with the family principal before opening traffic.

## Access and API changes

| Operation | OWNER | ADMIN | ADVISOR | MEMBER | VIEWER |
|---|---|---|---|---|---|
| Household financial summaries | Yes | Yes | Yes | Yes | Yes |
| Accounts, holdings, members and notes | Yes | Yes | No | No | No |
| Read documents | All | All | Own uploads and grants | Grants | No |
| Upload | Yes | Yes | Yes | No | No |
| Manage document readers | Yes | Yes | No | No | No |
| Invite non-admin users | Yes | Yes | No | No | No |
| Invite admin | Fresh TOTP | No | No | No | No |
| Suspend non-owner or revoke their sessions | Yes | No | No | No | No |

This policy assumes all roles may see household totals. Do not enroll external advisors if this is inappropriate. Reader grants are per user. A role or status change invalidates existing sessions. Access checks run on each new request. In-flight operations and files already downloaded cannot be recalled.

The invitation link carries a single-use credential in its URL fragment. Give it only to the verified owner of the invited email address. The server checks the supplied address against the invitation and cannot independently verify the recipient's mailbox. Invitations expire within 24 hours. No mail delivery is configured. Shared devices must sign out. Password login limits apply per process (10 failures per normalized email and 40 attempts per IP over 15 minutes across authentication routes). Use shared limits and trusted client IP handling before adding replicas or additional proxies.

Send decimal strings for amounts and quantities. Safe whole numbers are accepted. The server rejects excess precision rather than relying on storage rounding. Net worth values use decimal strings and include currency and a partial flag for missing valuations. Allocation returns `{currency, byClass}`. Mixed currencies or missing allocation prices return HTTP 409. There is no FX conversion. Use the household base currency with two decimal places. The default is USD. Reconcile missing valuations and prices before formal reporting.

## Operations

- Keep infrastructure backups and independent copies of both keys, protected separately. Losing a key can permanently prevent recovery. Standalone API deployments can mount key files using VAULT_KEY_FILE and MFA_KEY_FILE. Do not replace active encryption keys without a tested re-encryption procedure.
- Monitor TLS expiry, service health, disk quotas, PostgreSQL, ClamAV updates and failed authentication events. Never disable TLS verification. With a private build CA, pass the trusted PEM bundle as a BuildKit secret named build_ca. Configure the scanner trust store separately if a proxy is in use. Keep the private scanner network isolated.
- Business changes and their audit events share database transactions. Runtime database grants prevent updates or deletions of audit rows by the API. Protect database administrator access. Unknown login attempts go to structured stderr. Capture stderr independently. A requested download without a terminal event can indicate interruption or a logging failure. Investigate rather than assuming success.
- To enable off-host archival, provision an approved HTTPS endpoint and run `ops/audit.sql` with psql as database owner and a fresh AUDIT_DB_PASSWORD in the environment. Use the fo_audit database URL and a separate bearer credential in a scheduled worker. Run `node apps/api/dist/audit-export.js` with DATABASE_URL, AUDIT_URL and AUDIT_TOKEN in that worker only. Keep keys for the API out of the worker. Nothing is sent by default. Each run sends at most 100 records, oldest first, and expects durable 2xx acknowledgement. Deduplicate by event ID. Monitor job failures and pending event age, retry on the next run and alert if the backlog grows. Keep the receiver append-only with retention policies appropriate to the jurisdiction.
- Test isolated restores on a schedule. Reconcile counts and totals, verify document decryption and grants, invalidate restored sessions and outstanding invitations, check MFA state against personnel records and review audit receipts against the independent archive. Measure recovery time and data loss against approved targets.
- Rebuild from the frozen lockfile and review image digests, OS package advisories and application advisories before release. Generate an SBOM for the actual runtime image. The JavaScript dependency audit alone does not cover system packages.
