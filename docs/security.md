# Deployment and upgrade controls

## Financial data preflight

For existing databases, stop traffic, imports and other writers. Take a verified, encrypted backup of the database, role definitions and document volume together. Keep keys separately. Rehearse the upgrade on an isolated restore. Run the check below from the repository root on the restore, then on the target database before applying migrations. Point `psql` at the application schema with a role that can read all four financial tables. The restricted `fo_runtime` role lacks read access to transactions.

```sh
psql -X -f ops/check-financial-values.sql
```

The [read-only check](../ops/check-financial-values.sql) counts affected rows per table. A nonzero exit means stop. Keep the original backup, reconcile exceptions against source records with the data owner and recheck the corrected data before upgrading. Never infer a zero or delete a record to pass validation.

Allow time for table scans and exclusive locks during migration `20261231010000_finite_financial_values`. It validates holdings, transactions, prices and valuations in one transaction. It preserves nullable fields and signed amounts. If migration fails, keep traffic offline. Verify rollback of this migration and the status of any earlier migrations separately. After fixing the cause and verifying rollback, use Prisma's failed migration recovery procedure with `migrate resolve --rolled-back` before retrying. Never mark an incomplete migration as applied.

With Compose, rebuild the images and check that both migration and grants jobs succeeded before reopening the API and web service. Verify totals against source records. The financial constraints alone require no changes to MFA or stored files.

### Enable manual portfolio prices

Existing installations need the updated [runtime grants](../ops/runtime.sql) before accepting prices. Run the Compose grants job again during the upgrade, or apply the script as the database owner with the current application role password. Check that `fo_runtime` has SELECT and INSERT on `Price` and cannot update or delete its rows. This feature requires no schema migration. The API readiness probe alone does not verify price permissions.

Owners and administrators can choose **Record price** on a holding in **Portfolio**. Verify the instrument and the number of affected positions before saving. The unit price applies across all accounts holding that instrument in the household. Each save appends a new observation at server time. Correct mistakes by recording another price. No market data is fetched. Check the displayed UTC timestamps before relying on the report.

Prices use the household base currency and accept signed decimal strings with up to 20 integer and 8 fractional digits. Zero is a recorded price. The server checks the version shown to the editor. If another price was saved or the outcome is uncertain, cancel and refresh before submitting a new observation. Investigate future timestamps and clock discrepancies before retrying. Each new price and its audit event commit together.

The manager view uses a single database snapshot for holdings, prices and class totals. Missing prices or inconsistent currencies withhold class totals while keeping the rows visible for review. Account valuations remain the source for dashboard net worth. Changes to prices alone do not change that figure.

## Upgrade from the JWT version

Plan a maintenance window. Stop all writers and turn off the old web/API containers before upgrading. Keep the original Compose project name so the same volumes are mounted. Never run the old and new APIs against one database.

1. Take a verified, encrypted backup of PostgreSQL (including role definitions) and the document volume at the same point in time. Record the application revision, keys and restore procedure separately. Rehearse on a private clone. Rollback requires restoring the matching database, document volume, code and secrets together. Never delete volumes to resolve a migration error.
2. Resolve data inconsistencies with the owners. The migration rejects duplicate normalized email addresses, accounts with both member and entity owners, dangling document references and cross-household links. It splits shared instruments and copies their price histories. Review private instrument names, valuations, account currencies and historical records before granting access. Unassigned instruments remain unassigned. Empty account ownership denotes a household account.
3. Keep the existing database name, admin username and password. Reserve fo_runtime and fo_audit as new roles on the dedicated cluster. Use URL-safe alphanumeric identifiers and passwords for Compose. For an existing non-URL-safe password use a separately percent-encoded migration URL in a local override. Set an independent APP_DB_PASSWORD, MFA_KEY, VAULT_KEY, TLS files and WEB_ORIGIN as described in the README. Retire JWT_SECRET, JWT_EXPIRES_IN and the old API DATABASE_URL override. COOKIE_SECURE is always enabled by Compose. Never reuse a seeded demo installation for real data.
4. After validating the restore, build images, start only the backend with `docker compose up -d api` and inspect migration and grants job exit codes. If the security migration fails, check rollback, reconcile invalid records on the private clone, and use Prisma's migration recovery procedure. Do not mark an incomplete migration as applied.
5. All JWT sessions and old invite links are invalid. Confirm every existing privileged identity offline. For each owner and admin run `docker compose exec -T api node dist/auth/bootstrap.js --reset-mfa verified@example.org` on a private terminal and transfer the new TOTP key securely. This replaces any current TOTP key, revokes previous sessions and preserves the password. Treat the command as a privileged break-glass procedure with independent approval. Verify passwords are unique, remove demo credentials and review inactive users.
6. Follow the [vault migration guide](vault.md). Older volumes may be root-owned. Grant only the API user (UID 1000 in the pinned image) access, including read access to legacy files and write access to the directory. Check any user namespace mappings. Do not make the directory world-readable. Keep the original files until recovery tests pass.
7. Start web privately. Verify HTTPS, MFA, logout, suspension, history totals, document grants, scanner updates, audit forwarding and backups. Reissue invitations only to approved, verified recipients. Confirm access with the family principal before opening traffic.

## Offline password rotation

Use a trusted terminal after verifying the account owner and obtaining the required operator approvals. This command changes only an existing local password. The new password must be at least 12 characters and no more than 72 UTF-8 bytes. Avoid logging stdin or using a command-line password.

```bash
read -rsp 'New password: ' password
printf '%s\n' "$password" | docker compose exec -T api node dist/auth/bootstrap.js --reset-password verified@example.org
unset password
```

All sessions for that user and unused, unexpired invitations they issued are revoked in the same transaction as the password change and the `auth.password.reset` event. The command preserves the role, suspension state, MFA secret and counter. It cannot enable password login on a federated-only account. Reissue invitations individually after review. Reset a lost authenticator separately with the MFA command above.

## Access and API changes

| Operation | OWNER | ADMIN | ADVISOR | MEMBER | VIEWER |
|---|---|---|---|---|---|
| Household financial summaries | Yes | Yes | Yes | Yes | Yes |
| Accounts, holdings, prices, members and notes | Yes | Yes | No | No | No |
| Read documents | All | All | Own uploads and grants | Grants | No |
| Upload | Yes | Yes | Yes | No | No |
| Manage document readers | Yes | Yes | No | No | No |
| Invite non-admin users | Yes | Yes | No | No | No |
| Invite admin | Fresh TOTP | No | No | No | No |
| Review and end the user's own other sessions | Yes | Yes | Yes | Yes | Yes |
| Suspend non-owner or revoke their sessions | Yes | No | No | No | No |

This policy assumes all roles may see household totals. Do not enroll external advisors if this is inappropriate. Reader grants are per user. A role or status change invalidates existing sessions. Access checks run on each new request. In-flight operations and files already downloaded cannot be recalled.

### Confirm login account changes

Only an owner can suspend, restore or sign out a non-owner account. Confirm the target email and role in **Members & Access**. Suspension ends sessions and expires pending invitations issued by that account. Before restoring access, review retained document grants in **Documents**. Restoration requires a fresh sign-in. Expired invitations stay expired. Signing out an active account leaves it eligible to sign in again.

The web client sends the selected account's `email`, `role` and `status` in an `expected` object for both account status changes and session revocation. The server compares those fields under a row lock. On HTTP 409, review the refreshed account before confirming any further action. Older clients that omit the entire object still use the previous contract. Upgrade the API before the web client to enable the check.

If an account list read fails, **Retry accounts** reloads the directory. It never replays the change. If a write response is lost, check the current account and audit events before retrying. A later sign-out can affect sessions created in the meantime.

### Personal sessions

Open **Sessions** to see when your current session expires and how many other active sessions you have. A single device may have several sessions. Tabs sharing a cookie use the same session. The page refreshes after successful session checks, or you can select **Refresh**.

On a trusted browser, choose **Sign out other sessions** and then **Confirm sign out**. This ends the other active sessions for the account at the time the server processes the request. Your current session and its original expiry stay unchanged. New sign-ins remain possible. Use **Sign out** to leave this browser as well. If you suspect someone else knows your credentials, follow the credential recovery procedure and review the audit log.

`GET /api/auth/sessions` returns the current expiry and the count of other active sessions. `POST /api/auth/sessions/revoke-others` takes no account or session parameters. The server derives the scope from the authenticated session. A successful change records the actual count in `auth.sessions.revoke-others` in the same transaction. A retry that removes no sessions returns zero. If the outcome is uncertain, refresh the count before confirming another sign-out.

### Invitations and financial data

The invitation link carries a single-use credential in its URL fragment. Give it only to the verified owner of the invited email address. The server checks the supplied address against the invitation and cannot independently verify the recipient's mailbox. Invitations expire within 24 hours. No mail delivery is configured. Shared devices must sign out. Password login limits apply per process (10 failures per normalized email and 40 attempts per IP over 15 minutes across authentication routes). Use shared limits and trusted client IP handling before adding replicas or additional proxies.

Send decimal strings for amounts and quantities. Safe whole numbers are accepted. The server rejects excess precision rather than relying on storage rounding. Net worth values use decimal strings and include currency and a partial flag for missing valuations. Each history point also has a partial flag. It stays true until every current account has a recorded valuation at or before that UTC date. This conservative definition can mark periods before an account opened as partial. It does not measure valuation freshness. Allocation returns `{currency, byClass}`. Mixed currencies or missing allocation prices return HTTP 409. There is no FX conversion. Use the household base currency with two decimal places. The default is USD. Reconcile missing valuations and prices before formal reporting.

### Dashboard snapshots

`GET /api/accounts/net-worth/snapshot` returns `{summary, history}` for the signed-in household. Both are computed from the same repeatable-read snapshot. An empty history has no observations. A nonempty history ends with the same net worth, currency and partial flag as the summary. Incompatible currencies anywhere in the report cause HTTP 409 for the entire snapshot. All existing household summary roles retain access. Account details remain restricted.

Deploy the API before the updated dashboard. The standalone net worth and history endpoints remain available for callers that only need one result. Independent requests can observe different revisions.

### Recording account valuations

Use a calendar date (midnight UTC) or a UTC timestamp ending in `Z`. Timestamps must be exact to the millisecond. Additional fractional digits are accepted only when all are zero. For example, `12:30:00.123000Z` and `12:30:00.123Z` denote the same time. The API rejects nonzero sub-millisecond precision with HTTP 400 before writing anything. Review source timestamps before importing. Truncating multiple observations to the same millisecond can replace an earlier observation.

Saving at an existing timestamp revises that account's value. The web form records midnight UTC. A later observation on the same UTC day remains the latest value and determines that day's closing balance.

Owners and administrators can read one household account at a time with `GET /api/accounts/:id/valuations`. The response includes up to 25 valuations in descending time order, each with a UTC date, recorded currency and signed decimal value. To read older records, pass the returned `nextBefore` as the URL-encoded `before` parameter, including all three millisecond digits and the trailing `Z`. The boundary is exclusive. A null cursor ends the list.

Each page is read independently. Refresh from the first page after a correction or import. The account history shows stored balances, including the original sign of loans. Net worth treats both positive and negative loan balances as liabilities. Previous versions of a revised timestamp are unavailable here.

## Operations

- Keep infrastructure backups and independent copies of both keys, protected separately. Losing a key can permanently prevent recovery. Standalone API deployments can mount key files using VAULT_KEY_FILE and MFA_KEY_FILE. Do not replace active encryption keys without a tested re-encryption procedure.
- Monitor TLS expiry, service health, disk quotas, PostgreSQL, ClamAV updates and failed authentication events. Never disable TLS verification. With a private build CA, pass the trusted PEM bundle as a BuildKit secret named build_ca. Configure the scanner trust store separately if a proxy is in use. Keep the private scanner network isolated.
- Business changes and their audit events share database transactions. Runtime database grants prevent updates or deletions of audit rows by the API. Protect database administrator access. Unknown login attempts go to structured stderr. Capture stderr independently. A requested download without a terminal event can indicate interruption or a logging failure. Investigate rather than assuming success.
- To enable off-host archival, provision an approved HTTPS endpoint and run `ops/audit.sql` with psql as database owner and a fresh AUDIT_DB_PASSWORD in the environment. Use the fo_audit database URL and a separate bearer credential in a scheduled worker. Run `node apps/api/dist/audit-export.js` with DATABASE_URL, AUDIT_URL and AUDIT_TOKEN in that worker only. Keep keys for the API out of the worker. Nothing is sent by default. After applying the audit rejection migration, rerun `ops/audit.sql` as database owner with the existing worker password before restarting the worker. Each run sends up to 100 records. The receiver must persist the event before sending a 2xx status. The worker uses that status as the receipt and discards the response body. It starts with a new event when available and interleaves up to 20 retries, ordered by the oldest attempt on the database clock, then by fewer attempts and event ID. HTTP 400, 413, 415 and 422 are handled per record. Other failures (including HTTP 429 and service outages) stop the run. Individual rejections produce a nonzero exit after the batch. The next scheduled run retries pending events. Run one worker at a time. Deduplicate by event ID. Monitor job failures and pending event age, retry on the next run and alert if the backlog grows. Keep the receiver append-only with retention policies appropriate to the jurisdiction.
- Test isolated restores on a schedule. Reconcile counts and totals, verify document decryption and grants, invalidate restored sessions and outstanding invitations, check MFA state against personnel records and review audit receipts against the independent archive. Measure recovery time and data loss against approved targets.
- Rebuild from the frozen lockfile and review image digests, OS package advisories and application advisories before release. Generate an SBOM for the actual runtime image. The JavaScript dependency audit alone does not cover system packages.

### Container readiness

`GET /api/health` reports that the HTTP process is alive. The Compose API health check calls the internal `GET /ready` route on the API container before starting the web service. The bundled web proxy only forwards `/api/` requests. Check readiness directly inside the API container or inspect the container health status.

Readiness checks that the runtime connection is writable and has the essential user, session and audit permissions. It reads PostgreSQL metadata only. A failed check or a two-second deadline returns HTTP 503 with no diagnostic details. Concurrent checks share one query. A timeout does not cancel the underlying query, so probes keep reporting unavailable until that query settles. If this persists, inspect database connectivity, role grants, migrations and connection pool health. Recover the database connection or restart the affected API after addressing the cause.

The startup dependency does not remove a running instance from traffic or restart it when health changes. Monitor the API, storage and ClamAV separately. An unavailable scanner blocks new uploads even when the API is ready. Verify signature freshness before opening uploads.

### Audit delivery monitoring

The separate worker records the most recent rejection status and attempt count without logging the response body. A transport interruption or a failed receipt write can lead to duplicate delivery. Keep receiver deduplication active across restarts. If the receiver cannot sustain even two requests per run, retries can still stall while new events arrive. Check for future-dated attempts after clock changes and monitor the age of both queues. A receipt marks delivery even if a prior rejection row remains. Use this query under the audit role to monitor unresolved delivery by status. A null status indicates an event without a recorded rejection.

```sql
SELECT r."lastStatus", count(*) AS pending, min(e."createdAt") AS oldest,
       max(r."attempts") AS max_attempts
FROM "AuditLog" e
LEFT JOIN "AuditReceipt" a ON a."eventId" = e.id
LEFT JOIN "AuditRejection" r ON r."eventId" = e.id
WHERE a."eventId" IS NULL
GROUP BY r."lastStatus";
```
