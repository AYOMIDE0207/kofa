# Kofa backend (local development)

The site now runs from the same-origin Express server. SQLite data and private agent ID uploads are stored outside the static web root in a sibling `kofa-data` directory by default. Set `KOFA_DATA_DIR` to use another private location.

## Requirements

- Node.js 20 or newer
- A Paystack **test** secret key for checkout testing

## Setup on Windows

From `kofa`:

```powershell
Copy-Item .env.example .env
```

Edit `.env` and set a random `SESSION_SECRET` of at least 32 characters (for example, generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), your Paystack test secret key (`sk_test_...`), an admin email, and a strong `ADMIN_PASSWORD` of at least 12 characters. Then run:

```powershell
npm install
npm run admin:create
npm start
```

Open `http://localhost:3000`. Log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` to access the protected `/admin/` area. Public registration cannot create administrator accounts.

To create local demo accounts for login testing, run:

```powershell
npm run demo:accounts
```

The command prints a randomly generated password for each tenant, landlord, and active agent account. Save the passwords when they are shown; they are not saved to a file. These demo accounts are for local testing only.

Demo accounts retain the sample workspace content. Newly registered tenant, landlord, and agent accounts start with no personal saved homes, properties, inspections, payments, or commissions; workspace totals and lists are loaded from records belonging to the signed-in account.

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
