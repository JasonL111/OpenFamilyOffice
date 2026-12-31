# Startup readiness review

Baseline [ea385ce](https://github.com/JasonL111/OpenFamilyOffice/commit/ea385ce06ef94b684b133310c94c1a9a1a317cfc). Checks used an isolated PostgreSQL 16 database with the repository's runtime grants, synthetic sessions and a simulated local scanner.

Compose used a process liveness check to decide when to start the web service. With an unusable session table or a read-only connection, the HTTP process still returned 200 even though it could not issue a session.

The [internal readiness probe](../apps/api/src/readiness.ts) uses the API connection to check database writability and the privileges needed for user, session and audit operations. It queries PostgreSQL metadata and returns a boolean. The public liveness endpoint is unchanged. Upstream traffic still needs independent monitoring after startup.

| Check | Result |
|---|---|
| Healthy runtime role | Both probes passed. |
| Missing session read or delete, missing audit read or insert, missing schema or read-only connection | Readiness returned 503. Liveness remained available. Restoring the connection and grants returned readiness to 200. |
| Overlapping and delayed checks | Callers shared one query. Timed-out callers saw an unavailable result until that query settled. Subsequent checks recovered. |
| Scanner disconnected, then recovered | The first upload returned 503 with no stored file, document row or successful upload event. After recovery, the same synthetic upload created one encrypted file, one row and one audit event. Core readiness stayed available. |

[Tests](../apps/api/tests/readiness.test.ts) · [Operational limits](security.md#container-readiness)
