# Document vault

## Access and limits

| Role | Read | Upload | Manage readers and links |
| --- | --- | --- | --- |
| Owner, admin | All household documents | Yes | Yes |
| Advisor | Own uploads and explicit grants | Yes | No |
| Member | Explicit grants | No | No |
| Viewer | None | No | No |

### Find a document

Use **Search titles** and **Filter by category** together to narrow the list. Titles match a case-insensitive substring. The browser filters the documents returned for the current user. The application keeps the filters in page memory and leaves them out of URLs, saved preferences and API requests. **Clear filters** restores the full visible list.

After a successful upload the filters reset to show the new item. If an upload or access change succeeds but the list cannot refresh, use **Retry list**. This reads the list again without repeating the write. Titles can use up to 180 UTF-16 code units, including up to 180 common Chinese characters. Some characters such as emoji use two code units.

### Review access

Owners and admins can choose **Review by user** in the vault. Select a user to check all related encrypted documents in the household, including items outside the current title and category filters. The review is read-only. Use **Refresh review** after changing a role or account status.

- **Manager role** covers the whole vault for owners and admins. **Advisor upload** covers an advisor's own uploads. **Direct grant** means the account appears on the document's additional reader list. A document can have more than one source of access.
- **Allowed** describes the current role, account status and document policy. The reader must still sign in and meet any MFA requirements. The review does not download files or verify their availability.
- **Blocked** includes suspended or invited users and viewers with retained grants. Before reactivation or a role change, review these entries. Removing a direct grant leaves independent sources of access in place.

Use the main document list to change access. Opening the editor or submitting an upload closes the review. The server checks the account and document again on each download. Copies already saved by a reader cannot be recalled.

Save or cancel an open access editor before switching documents or filters. Refreshing the same document revision keeps your selections. If the revision changes, the item disappears or the list cannot be verified, reopen **Manage access** from a refreshed list before making further changes.

The manager's **Manage access** action replaces the additional reader list. It identifies the uploading advisor, whose own access is independent of any additional grant. A stale edit is rejected.

Suspending an account blocks new requests and preserves existing grants. Managers can review suspended members and advisors in **Manage access**. Leave a reader checked to keep the grant for reactivation, or uncheck it to revoke the grant. A suspended account cannot receive new grants. Review grants before reactivating an account.

The browser refreshes the list after successful session checks on return to the page and each minute while visible. Removing a grant can leave a previously rendered title visible until the next refresh. The server checks access on each download. A download audit event ending in `sent` records completion at the server socket, not receipt by a person.

Each household can store up to 10,000 documents or 5 GiB of content, whichever comes first. New uploads must be PDF, PNG or JPEG, up to 20 MiB. Extension, declared type and file signatures are checked. These checks cannot prove a document is safe to open. Production requires a clean clamd verdict. Isolate the scanner on a trusted private network because the clamd protocol transmits file bytes without TLS. Keep its definitions current, configure limits for the largest supported file, and alert on unavailable or stale scanning. Do not expose port 3310 to the host or internet. Development and tests skip scanning only when `CLAMAV_HOST` is unset.

Each document has an independent random data key. AES-256-GCM protects both the file contents and the wrapped key, binding them to the household, document and immutable storage metadata. The service checks authentication before responding. Restrict the application's `VAULT_KEY` to the API and recovery operators and back it up separately. Changing this value in place makes existing files unreadable. This release does not automate key rotation. Encrypt database, filesystem, backups and scanner scratch space separately. Database titles and related metadata remain readable to privileged database users.

## Upgrading a plaintext vault

1. Stop writes and keep the web service offline. Verify a consistent encrypted backup of the old database and document volume. Include previous keys for any already encrypted files. Account for enough disk space for both copies. Confirm that the API runtime user can read and write the documents directory. Older installations may have files owned by root.
2. Apply the database migration described in the main README. Ensure clamd is ready. Legacy files can reach 50 MiB, so check `StreamMaxLength`, `MaxFileSize`, `MaxScanSize` and any archive limits. Enable limit alerts and review scanner logs.
3. Run the following commands with the new API service environment and the original volume mounted. Each run scans plaintext, writes separate encrypted copies, verifies their contents and records successful conversions. A second run should report zero conversions and the same verified count. API reads exclude unconverted rows.

   ```sh
   docker compose run --rm api node dist/modules/documents/migrate.js
   docker compose run --rm api node dist/modules/documents/migrate.js
   ```

4. Stop on any error. Investigate rejected content in quarantine. For an interrupted write, preserve both the UUID original and its corresponding `.v1` file. Verify the original against backup before moving a partial copy aside. Rerun with the same key. The tool does not overwrite existing encrypted files.
5. Rehearse restoring a fresh encrypted backup in isolation. Verify counts, grants and representative downloads. Only after approval, remove matching unencrypted originals with the following explicit step. The first pass authenticates all encrypted files and compares every available original. A mismatch stops the process before any file is removed. The second pass verifies each pair again immediately before removal. Keep the vault offline until completion. Filesystem changes are not transactional, so an outage during this second pass can still leave a partial cleanup. After correcting the interruption, rerun the same command with the same key and backup in place.

   ```sh
   docker compose run --rm api node dist/modules/documents/migrate.js --purge-legacy
   ```

6. Reconcile the directory with database storage keys and inspect orphaned files, stale snapshots and old backups according to the retention policy. Unlinking a file cannot guarantee erasure from storage media. Resume access only after checking permissions and downloads.
