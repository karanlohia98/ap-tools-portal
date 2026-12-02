# AP Tools — production & inventory portal

Daily EOD entry, production process, orders (multi-product, partial delivery), customers, raw materials (with per-brand stickers/printing), bills and order confirmations as PDF, profit.

Runs entirely on Cloudflare's free plan:

| Piece | Cloudflare product |
|---|---|
| The page (`public/index.html`) | Pages |
| Save / load API (`functions/api/[[path]].js`) | Pages Functions |
| Database (`schema.sql`) | D1 |
| Staff login | Zero Trust → Access |

No server to look after, nothing paid. Data lives in your own Cloudflare account.

---

## One-time setup (about 20 minutes, all in the Cloudflare dashboard)

### 1. Create the database
1. Sign up / log in at dash.cloudflare.com.
2. **Storage & Databases → D1 SQL Database → Create**. Name it `ap-tools`.
3. Open it → **Console** tab → paste everything from `schema.sql` → **Execute**.

### 2. Put the site online
1. **Workers & Pages → Create → Pages → Connect to Git** and pick this repository.
2. Build settings: Framework preset **None**, Build command **(leave empty)**, Build output directory **`public`**.
3. **Save and Deploy**. You get an address like `ap-tools-portal.pages.dev`.

### 3. Connect the database and set the owners
In the Pages project → **Settings**:
1. **Bindings → Add → D1 database**: Variable name **`DB`**, database **`ap-tools`**.
2. **Variables and Secrets → Add**:
   - `ADMINS` = your email (and any editors), comma-separated. They can change settings, company details, lock material usage and restore backups.
   - `VIEWERS` (optional) = emails that may only look.
   - Everyone else you let in (step 4) is **staff**: daily entries, orders, bills, customers, materials.
3. **Deployments → … → Retry deployment** so the settings take effect.

### 4. Turn on login (Cloudflare Access)
1. **Zero Trust** (left menu) → pick the Free plan if asked.
2. **Access → Applications → Add an application → Self-hosted**.
   - Application domain: `ap-tools-portal.pages.dev` (your address from step 2).
   - Add a second domain `*.ap-tools-portal.pages.dev` so preview links are protected too.
3. Policy: **Allow**, Include → **Emails** → list everyone who should get in (owner, staff, viewers).
4. Login method: **One-time PIN** (they type their email and get a code). Save.

Open the site — it asks for the email code, then the portal loads.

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
