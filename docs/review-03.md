# Browser session review

Reviewed the built web application at [f9692d6](https://github.com/JasonL111/OpenFamilyOffice/commit/f9692d647aa33dc04bed78e0f428617d57760810) using an isolated Chromium context, synthetic financial data and mocked same-origin requests. Server authorization remains authoritative. This review covers data already rendered in the browser.

| Observed behavior | Change | Verification |
|---|---|---|
| A protected request returned 401 but the page still displayed the signed-in user's email and navigation. | Discard the authenticated view on a protected 401. Check session identity when returning to the page and each minute while visible. Ignore responses from a previous session. | Expired request and restored-page scenarios return to sign-in. Invalid login credentials still produce a visible error. |
| Signing out in one tab left the balance and email visible in a second tab. | Notify other same-origin tabs when the session cookie changes. The message contains no identity, token or financial data. | Open two tabs, sign out once and confirm both lose the private view. |
| A failed logout raised an uncaught error and left the user without a visible warning. | Hide the protected content during sign-out. On failure, warn that the server session may remain active and offer a retry. | Simulate an unavailable service, verify the warning, then retry successfully. |

## Regression checks

After building the web app, run the [browser tests](../apps/web/tests/session.test.mjs) with a local Chromium executable. CI runs them against the built assets with Google Chrome.

```sh
pnpm --filter @fo/web build
CHROME_BIN=/usr/bin/chromium pnpm --filter @fo/web test
```

Tab notifications require BroadcastChannel. Suspended tabs and browsers without this capability rely on subsequent session checks. A failed network request cannot confirm server revocation. These controls cannot recall previously downloaded data.
