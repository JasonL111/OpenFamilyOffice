# Account valuation review

Baseline [0c5e077](https://github.com/JasonL111/OpenFamilyOffice/commit/0c5e0770804b12e944298a183e9a0c87b50be4f7). The review used synthetic accounts, an isolated PostgreSQL database and a local Chromium build with simulated API requests.

| Observation | Change and verification |
|---|---|
| Distinct observations within a millisecond could update the same row. The previous value was lost even though the caller submitted a different timestamp. | Reject nonzero precision below a millisecond before converting the input to a Date. Test that a rejected write changes neither the value nor the successful audit count. Preserve exact revisions and distinct millisecond timestamps. |
| Changing accounts or cancelling left the previous date and amount in the next account's form. | Keep the target and inputs together in a single draft, name the account in the form and clear the draft on change or cancellation. |
| A second save could run while the first was pending. A delayed response could close a different account's editor. | Lock the form and target during a save. Verify one request on double click, preservation on failure and an exact retry with a large decimal string. |
| A date-only entry could precede another observation on the same day, leaving the latest balance unchanged without context. | Show the last valuation time in UTC and explain when an existing observation is later. Check account, summary and daily balances after backfilling and crossing UTC midnight. |

[API tests](../apps/api/tests/finance.test.ts) · [Browser tests](../apps/web/tests/valuations.test.mjs) · [Input and reporting rules](security.md#recording-account-valuations)

The net worth calculation is unchanged. An independent integer-cent calculation matched all 2,004 synthetic scenarios, including missing and staggered observations. This review did not check real balances or recover historical values overwritten before this change. Reconcile any affected imports against their original records.
