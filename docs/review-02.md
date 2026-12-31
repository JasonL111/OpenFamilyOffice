# Operational controls review

Baseline [d300a1b](https://github.com/JasonL111/OpenFamilyOffice/commit/d300a1b190f95aae876ea551a78e45b24d4c3d94) after PR #1. This review used the application code, operator instructions, synthetic data and an isolated PostgreSQL database. It covers recovery procedures and reporting integrity. It does not establish production readiness or regulatory compliance.

| Finding | Effect | Control and regression coverage |
|---|---|---|
| Local credentials could be initialized but operators lacked a supported password rotation command. | Retiring an old password could require manual database changes. | [Offline reset](../apps/api/src/auth/bootstrap.ts) changes the hash and revokes sessions and pending invitations in one audited transaction. [CLI test](../apps/api/tests/bootstrap.test.ts) checks invalid input, suspended accounts, preservation of MFA and unaffected accounts. |
| The audit forwarder stopped the batch on every non-success status. | A persistent rejection of one record could delay all later events. | [Delivery worker](../apps/api/src/audit-export.ts) distinguishes record rejections from service failures, rotates retries and keeps receipts separate. [Tests](../apps/api/tests/controls.test.ts) exercise an entire rejected batch, a new event and recovery. |
| The vault cleanup checked each file only as it reached it. | An existing mismatch late in a run could become apparent only after removing other originals. | [Migration](../apps/api/src/modules/documents/migrate.ts) validates the whole vault before removal and rechecks each file. [Tests](../apps/api/tests/vault-recovery.test.ts) include interruption, wrong keys, changed copies, a second mismatching record and repeat runs. |
| Only current net worth showed missing valuations. | A chart could suggest historical totals were complete after all accounts had a current valuation. | [History](../apps/api/src/modules/accounts/finance.ts) flags each partial day and [Dashboard](../apps/web/src/pages/Dashboard.tsx) distinguishes it visually. [Tests](../apps/api/tests/finance.test.ts) include missing and staggered valuations. |

## Release checklist

1. Back up the database and vault together. Apply the new migration before deploying the worker. Existing audit export installations must rerun [the worker grants](../ops/audit.sql) with their existing worker credentials. Confirm the receiver deduplicates by event ID. Monitor nonzero exits and pending delivery age.
2. Use [the operator guide](security.md) for account recovery. Verify the account owner out of band. Password rotation invalidates pending invitations issued by that user. The deployment does not rotate any credential automatically.
3. Keep traffic stopped throughout [vault cleanup](vault.md). Filesystem deletion is resumable and cannot be rolled back as a single transaction. Retain a tested backup.
4. Review each household's valuation history. Completeness is measured against current accounts. A reported total may include stale valuations even if every account has a prior observation.
