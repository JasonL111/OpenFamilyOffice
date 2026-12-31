# Portfolio entry review

Baseline [a4f066c](https://github.com/JasonL111/OpenFamilyOffice/commit/a4f066ce9bee4b5c7d4504e373f627af2ba374f8). Tests used synthetic holdings, PostgreSQL 16 and a local Chromium build with simulated API requests.

| Observation | Change and verification |
|---|---|
| Simultaneous first entries for one ticker from different accounts sometimes failed. Only 3 of 12 entries succeeded in the first trial. | Use PostgreSQL `ON CONFLICT DO NOTHING`, then read by household, symbol and class within the transaction. All 12 entries succeeded in the repeat trial, with 12 matching audit records. Check that existing names are preserved, incompatible currencies are rejected and private holdings without a ticker remain separate. |
| Double-clicking Add during a slow response sent two writes. A late success could clear a new draft. | Lock the form during submission. Verify one request, retention of the original draft on rejection and an explicit retry with the exact decimal quantity. |
| Failed reads could look like an empty portfolio, including after a successful save. | Only show an empty list after a successful read. Identify successful writes when refresh fails and offer a read-only retry. Check both account and holding read failures. |

[Database tests](../apps/api/tests/finance.test.ts) · [Browser tests](../apps/web/tests/portfolio.test.mjs)

The form guard applies to one page. Each independently submitted holding remains a separate position. If the server response is lost, reload and check the holdings before submitting again. This change does not reconcile historical entries.

For finite decimal inputs, an independent integer calculation matched 4,115 class totals across 1,500 synthetic portfolios. Missing quotes still prevent a partial allocation from being returned. This change does not introduce a new pricing or valuation policy.
