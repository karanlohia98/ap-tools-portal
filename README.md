# AP Tools — production & inventory portal

Daily EOD entry, production process, orders (multi-product, partial delivery), customers, raw materials (with per-brand stickers/printing), bills and order confirmations as PDF, profit.

Runs entirely on Cloudflare's free plan:

| Piece | Cloudflare product |
|---|---|
| The page (`public/index.html`) | Workers static assets |
| Save / load API (`src/worker.js` → `functions/api/[[path]].js`) | Workers |
| Database (`schema.sql`) | D1 |
| Staff login | Zero Trust → Access |

No server to look after, nothing paid. Data lives in your own Cloudflare account.

---

## One-time setup (about 20 minutes, all in the Cloudflare dashboard)

### 1. Create the database
1. Sign up / log in at dash.cloudflare.com.
2. **Storage & Databases → D1 SQL Database → Create**. Name it `ap-tools`.
3. Open it → **Console** tab → paste everything from `schema.sql` → **Execute**.

### 2. Put the site online (Worker)
1. **Workers & Pages → Create → Import a repository** and pick this repository. Deploy command: `npx wrangler deploy` (the default).
2. Copy the **Database ID** of `ap-tools` (D1 → your database → top of the page) into `wrangler.jsonc` in place of `PASTE-DATABASE-ID-HERE` and push. Cloudflare redeploys on every push.
3. You get an address like `ap-tools-portal.<your-subdomain>.workers.dev`.

### 3. Set the owners
In the Worker → **Settings → Variables and Secrets → Add** (type *Text*):
- `ADMINS` = your email (and any editors), comma-separated. They can change settings, company details, lock material usage and restore backups.
- `VIEWERS` (optional) = emails that may only look.
- Everyone else you let in (step 4) is **staff**: daily entries, orders, bills, customers, materials.

`wrangler.jsonc` has `keep_vars: true`, so these stay in place on every deploy.

### 4. Login
The portal has its own sign-in screen. Default: username **admin**, password **12345** — change it soon:
Worker → **Settings → Variables and Secrets → Add** → `LOGIN_USER` and `LOGIN_PASSWORD` (type *Secret* for the password). Changing the password signs everyone out.
Everyone who signs in this way gets full (owner) access.

Optional, stronger: put **Cloudflare Access** (Zero Trust → Access → Applications → Self-hosted, policy *Allow → Emails*, login *One-time PIN*) in front of the address. Then each person signs in with their own email, and `ADMINS` / `VIEWERS` (step 3) decide who can do what.

### 5. Bring your data across
1. In the **old** portal (on claude.ai): **Company → Data and backup → Download full backup (.json)**.
2. In the **new** portal, signed in as an ADMINS email: **Company → Restore from a backup file** → pick that file.

Done. From then on use only the new address.

---

## Backups
**Company → Download full backup** any time. D1 also keeps 7 days of point-in-time history on the free plan (D1 → your database → Time Travel).

## Free-plan headroom
D1 free: 5 million rows read and 100,000 rows written per day, 500 MB per database. This portal uses a tiny fraction (a year of daily entries is a few MB). Each open page checks for changes every 15 seconds while visible.

## Changing the page
`public/index.html` is the whole app (plain HTML/JS, no build step). `src/shim.js` is already inlined into it — it connects the page to `/api`. Push to GitHub and Pages redeploys on its own.

<!-- build trigger 2026-12-03T08:51:29Z -->
<!-- build trigger 2026-12-03T08:55:50Z -->
