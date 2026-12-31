# Document access review

Baseline [5f5a453](https://github.com/JasonL111/OpenFamilyOffice/commit/5f5a453aae277a23c8a23e18301065bdc9272529). The review used synthetic accounts and documents in disposable PostgreSQL and Chromium with mocked same-origin API calls.

| Observed behavior | Change and regression check |
|---|---|
| A suspended reader was absent from the editor. Saving an unchanged list silently removed the grant. | Show existing suspended readers as checked. Allow retention or removal only on the document revision being edited. Verify the user cannot read during suspension or be newly added while suspended. |
| The uploading advisor looked like any other optional reader. | Identify the uploader for managers. Explain the advisor's own access separately from additional grants. Confirm other roles receive neither reader IDs nor the uploader ID. |
| A previously shared title stayed visible after a member returned to the page following revocation. | Refresh the list on successful session checks. Test the return to the page and check list and download decisions for a member and a second advisor before, during and after sharing. |
| A rejected download replaced the application with a JSON error. | Use the session-aware client. Verify sign-in on expiry, in-page notification and refresh for an unavailable document, and exact file name and bytes on retry after a busy response. |

See the [operator guide](vault.md), [API regression tests](../apps/api/tests/vault.test.ts) and [browser regression tests](../apps/web/tests/vault.test.mjs). These changes require the updated API and web client. Refresh any older open client before editing grants. Lists reflect the last successful check. The server still authorizes every new download, and revocation cannot recall an in-flight transfer or a saved copy.
