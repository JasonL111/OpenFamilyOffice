# OpenFamilyOffice

Self-hosted family wealth dashboard, accounts, portfolio, documents and members. React and Express use a same-origin API, PostgreSQL, Prisma, bcrypt passwords and revocable 8-hour sessions. Treat financial and legal data as confidential. Review the [security and upgrade guide](docs/security.md) and [vault runbook](docs/vault.md) before connecting real data.

## Complete a partial net worth total

When an account has no valuation, the dashboard excludes it from the current total. Owners and administrators can select **Review missing valuations** to open the filtered account list. Choose **Record Valuation** on the relevant row, enter the date and amount, and save. A recorded zero counts as a valuation. **Show all accounts** returns to the full list.

The count reflects the last successful account list read. If a save succeeds but the list cannot refresh, use **Retry account list** to reload without resubmitting. Earlier dates on the chart can still be partial if they precede an account’s first valuation.

## Check an earlier account balance

Owners and administrators can open **Accounts** and select **History** on an account. Use **Older** and **Newer** to review the recorded amounts and UTC times. **Refresh history** returns to the latest page. History shows the current amount at each timestamp. If you enter the same date twice in the form, the second amount replaces the first at midnight UTC. A later balance on that day still determines the closing value.

## Production Compose

Use a dedicated host with encrypted storage, Docker Compose v2, a trusted TLS certificate, a private management channel and time synchronization. The examples use Bash. Build from the repository root.

1. Set restrictive file permissions with `umask 077`. For a new installation, copy `.env.example` to `.env`. Generate two **different** database passwords with `openssl rand -hex 32` and two independent encryption keys with `openssl rand -base64 32`. Store keys separately in a secret manager. Keep them stable across restarts, upgrades and restores. Compose passes them as environment variables, so restrict Docker access.
2. Put the certificate chain and private key in `secrets/fullchain.pem` and `secrets/privkey.pem`. Set `WEB_ORIGIN` to the exact public HTTPS origin without a trailing slash. Only loopback port 8443 is published by default. Set `WEB_BIND` to an approved private interface when required and restrict access with a firewall. The bundled nginx is the single trusted proxy. No direct API, scanner or database ports are published.
3. Start the database, scanner and API. Compose runs migrations and configures a restricted database role before starting the API.

   ```sh
   docker compose config -q
   docker compose build
   docker compose up -d api
   docker compose ps -a
   ```

4. On an **empty** installation create the first owner once from a trusted terminal. Use a new password of at least 12 characters and at most 72 UTF-8 bytes. Record the printed TOTP key directly in the owner's authenticator (6 digits, 30 seconds). Keep terminal output private.

   ```bash
   read -rsp 'Owner password: ' password
   printf '%s\n' "$password" | docker compose exec -T api node dist/auth/bootstrap.js owner@example.org
   unset password
   docker compose up -d web
   ```

5. Sign in over HTTPS with the owner's password and authenticator code. Invite users from Members. Verify each recipient and deliver their single-use invitation privately. Ensure ClamAV has current signatures before allowing uploads. Check backups, alerting, permissions and end-to-end access with synthetic records.

## Existing installation

**Do not bootstrap again.** Stop traffic and all writers, take a verified backup and run the [financial data preflight](docs/security.md#financial-data-preflight) before upgrading. Installations moving from the JWT version must also follow the [full upgrade procedure](docs/security.md#upgrade-from-the-jwt-version) for sessions, invitations, MFA, documents and the money API.

## Local development and regression tests

Use Node 24, pnpm 10.34.11 and a private PostgreSQL 16 instance. For local development supply a separate database and keys. Put persistent local values in an untracked `apps/api/.env` or export them to the process. The example generates keys for a throwaway install only.

```bash
npm install --global pnpm@10.34.11
pnpm install --frozen-lockfile
export DATABASE_URL='postgresql://user:password@localhost:5432/ofo_dev'
export VAULT_KEY="$(openssl rand -base64 32)"
export MFA_KEY="$(openssl rand -base64 32)"
pnpm db:generate
pnpm db:deploy
pnpm build
read -rsp 'Owner password: ' password
printf '%s\n' "$password" | node apps/api/dist/auth/bootstrap.js owner@example.org
unset password
pnpm dev
```

Open http://localhost:5173. Development defaults to insecure cookies on localhost and skips malware scanning unless CLAMAV_HOST is set. Never use that profile with real data.

For tests provide a **separate disposable** database. The test runner generates temporary keys, a vault directory and isolated PostgreSQL schemas. Use a role with permission to create schemas.

```sh
export TEST_DATABASE_URL='postgresql://user:password@localhost:5432/ofo_test'
pnpm test
psql "$TEST_DATABASE_URL" -X -f ops/check-upgrade.sql
pnpm audit
```
