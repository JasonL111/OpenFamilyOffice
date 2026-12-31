# Household dashboard review

Baseline [4699fd0](https://github.com/JasonL111/OpenFamilyOffice/commit/4699fd0ba80dccbc5f223b4f8079423ccc941a66). The review used synthetic households, PostgreSQL 16 and Chromium with simulated responses.

| Observation | Change and verification |
|---|---|
| A revision between two requests could leave the dashboard total and the last history point out of sync. | The dashboard now requests a single snapshot. PostgreSQL traces confirmed a repeatable-read transaction around all three data reads. Across 30 concurrent snapshot reads and 12 revisions, the latest values, currency and completeness flags agreed. |
| Returning to an open tab could leave both views out of date. | After foreground session verification, reload the snapshot. Regular session checks alone do not poll the entire valuation history. Household and role changes still return the user to sign-in. |
| When one request failed, the page showed only part of the report. | Publish cards and chart together. Clear the report on failure, allow a retry and ignore late responses from older loads. |

[API regression tests](../apps/api/tests/finance.test.ts) · [Browser regression tests](../apps/web/tests/dashboard.test.mjs) · [Reporting contract](security.md#dashboard-snapshots)

A consistent snapshot can still include old valuations. The partial indicator tracks missing valuations. It does not establish their freshness. Updates made while the tab stays active are visible on reload or the next verified return to the page.
