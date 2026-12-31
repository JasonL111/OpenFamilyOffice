# Financial import and upgrade review

Baseline [0d6d398](https://github.com/JasonL111/OpenFamilyOffice/commit/0d6d3986b99fb2dbb3d39ed0fdd1d321afe677b0). Verification used synthetic records and disposable PostgreSQL 16 databases. The account valuation and holding API routes already reject non-finite inputs. A database import could still leave an invalid value that appeared as zero in the application. A synthetic valuation then appeared complete in current and historical net worth. Affected quantities or quotes also understated allocation.

The [migration](../apps/api/prisma/migrations/20261231010000_finite_financial_values/migration.sql) validates all seven financial decimal columns in a single transaction. The three transaction columns are covered for consistency with other imports. They do not currently feed the reports. Existing numeric precision, nullable fields and signed values are preserved.

| Check | Observed result |
|---|---|
| Old database with one invalid valuation | The read-only preflight stopped with one affected row. In a separate migration trial, all seven constraint additions rolled back and the original row remained. |
| Recovery rehearsal | After reconciliation against the synthetic source, the check passed and all seven constraints validated on retry. |
| New database | Non-finite writes to all seven fields failed. The original amounts and reports were unchanged. |
| [Upgrade regression](../ops/check-upgrade.sql) | Valid zero, negative, null and high-precision values survived. Updates to every covered column and an invalid valuation insert were rejected. |

[Run the preflight before upgrading](security.md#financial-data-preflight). Budget for scans and exclusive locks. No financial records are repaired automatically.
