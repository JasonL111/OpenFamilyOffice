# Invitation state review

The baseline was [81a7e6c](https://github.com/JasonL111/OpenFamilyOffice/commit/81a7e6c54d1a74be97b23769e572cd0eee124890). We used a local build, synthetic invitations, mocked same-origin responses in Chromium and an isolated PostgreSQL database.

| Observation | Correction and regression coverage |
|---|---|
| The pending list and one-time link remained on screen after the invitation expired. | Schedule removal at the next expiry and recheck pending records when the session is verified. A short-lived invitation disappears before the next periodic check. |
| An invitation used or revoked elsewhere could still be copied. Refreshing the list alone did not clear the displayed link. | Match the issued ID against current pending records. Recheck before copying and hide the link on verification failure. Test a second invitation for the same email, external revocation and an unavailable service. |
| A repeated revocation returned an error but left a stale pending item. | Show the error and reload the list after either outcome. Check both normal revocation and a record that is already unavailable. |

The [pending query](../apps/api/src/modules/auth/invite.routes.ts) excludes used and expired records on the server. The original history request remains available to authorized managers. [API assertions](../apps/api/tests/auth.test.ts) cover household scoping, historical records, and response fields. [Browser tests](../apps/web/tests/invites.test.mjs) use a simulated clipboard.

No changes to issuance or registration policy. Issuing another invitation to the same email does not cancel earlier invitations. Revoke any unwanted invitations individually. Remote changes may remain visible until the next check. Registration always validates the invitation again. A previously copied link cannot be recalled from a clipboard or message.
