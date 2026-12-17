# Kofa backend (local development)

The site runs from the same-origin Express server and uses PostgreSQL through `DATABASE_URL`. Apply `supabase/migrations/20261208000000_initial_schema.sql` and the later migrations (including `20261216115000_password_reset_tokens.sql`) to the development Supabase project before starting the app. The SQLite database and its export remain separate and are not imported automatically. The legacy export command is `npm run migration:export`.

## Requirements

- Node.js 20 or newer
- A PostgreSQL connection string for the **development** Supabase project

## Setup on Windows

From `kofa`:

```powershell
Copy-Item .env.example .env
```

Edit `.env` and set `DATABASE_URL` to the development project, a random `SESSION_SECRET` of at least 32 characters (for example, generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), an admin email, and a strong `ADMIN_PASSWORD` of at least 12 characters. Then run:

```powershell
npm install
npm run admin:create
npm start
```

Open `http://localhost:3000`. Log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` to access the protected `/admin/` area. Public registration cannot create administrator accounts.

Password recovery uses the configured SMTP sender. Set `APP_URL` to the canonical site URL and configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` in the private `.env` file. Never commit the SMTP password. Reset links are single-use and expire after 30 minutes.

The demo-account creation command has been retired. The application does not create demo users or sample properties; accounts and listings come from real registrations and posts submitted through the platform.

Newly registered tenant and landlord accounts start with no personal saved homes, properties, inspections, payments, or commissions; workspace totals and lists are loaded from records belonging to the signed-in account. New agents enter a restricted, unverified workspace and submit identity documents from Profile; an administrator must approve the document before agent tools are unlocked. Property photos and private agent identity documents are stored in the private `property-photos` and `agent-ids` Supabase Storage buckets.

## SQLite export import

The importer reads `../kofa-export` and is a read-only dry run by default. It validates the records and files, checks that both configured URLs identify `kofa-development`, and refuses to proceed if the target contains application records or an earlier import-ledger entry. Sessions are skipped. The original SQLite database and export are not changed.

Before a dry run, apply `supabase/migrations/20261209055733_kofa_import_ledger.sql` manually to the development database after confirming the initial application schema is present. The importer never applies migrations. Then run:

```powershell
npm run migration:import
```

The explicit dry-run form is also available:

```powershell
npm run migration:import -- --dry-run
```

Review the reported record and file counts. A real import requires `--apply` and uploads files and records to the verified development project:

```powershell
npm run migration:import -- --apply
```

Do not use `--apply` until the dry run has been reviewed and the development database is empty. There is no nonempty-target override.

Landlords can delete uploads that have never been published by an agent. Deleted properties disappear from active public, agent, landlord, and admin property listings; their records remain internally for related history. Once an agent has published a home, the landlord must give a reason for a deletion request; an administrator approves or rejects it with a required reply in Admin → Properties → Property deletion requests. Approved removals disappear from active listings while the request and its admin response remain available to the landlord.

Property detail pages embed an interactive Google Map centered on the listing's area and state. The map is approximate and does not receive the private street address; viewing it requires an internet connection. Visitors can request directions; only after consent does the browser read their location once, and it is sent to Google Maps only if they open the route. Kofa does not send the coordinates to its server or track the visitor.

## Implemented API

- `/api/auth/*`: registration, login, logout, and current session
- `/api/listings`: public listing search/detail
- `/api/saved-homes` and `/api/tenant/*`: tenant saved homes, inspections, payments, and overview data
- `/api/properties` and `/api/agent/*`: landlord uploads and agent publishing
- `/api/landlord/*`: landlord-owned properties, payments, and overview data
- `/api/landlord/properties/:id/deletion-requests` and `/api/admin/property-deletion-requests`: reasoned, admin-reviewed property deletion requests and replies
- `/api/inspections` and `/api/agent/inspections/*`: tenant requests and agent status updates
- `/api/payments/*`: payment initialization and verification (currently disabled with a coming-soon response)
- `/api/admin/*`: separate admin-only user, property, payment, report, and overview operations

Admin HTML files under `/admin/` and all `/api/admin/*` routes require an active administrator session. Uploaded agent ID files are not publicly served.

## Payment limitations

Online checkout is currently disabled; payment attempts are rejected by the server, while existing payment and commission history remains viewable. The Paystack integration is not ready for live funds. Re-enabling payments requires test-mode validation, provider webhook handling, bank/transfer setup, deployment hardening, backups, and a privacy/security review.

## Tests

```powershell
npm test
```
