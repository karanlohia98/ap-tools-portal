// AP Tools portal API — Cloudflare Pages Function backed by a D1 database bound as `DB`.
// Data is stored as JSON documents addressed by path ("collection/id"), the same shape the portal page uses.
//
// Who is who: either the simple login below (username + password, one shared admin account), or
// Cloudflare Access in front of the site, which passes the signed-in email in `cf-access-authenticated-user-email`.
//   ADMINS  (env, comma-separated emails) — owner/editors: everything, incl. settings and restore.
//   VIEWERS (env, comma-separated emails) — read only.
//   anyone else let in by Access — staff: daily entries, orders, bills, customers, materials.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const list = (v) => String(v || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

// ---- Simple username/password login (used when Cloudflare Access is not in front of the site) ----
// Set LOGIN_USER and LOGIN_PASSWORD under the Worker's Settings → Variables and Secrets to change them.
// Changing the password signs everyone out.
const loginUser = (env) => String(env.LOGIN_USER || 'admin');
const loginPass = (env) => String(env.LOGIN_PASSWORD || '12345');
const COOKIE = 'ap_session';
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode('ap-tools|' + (env.SESSION_SECRET || '') + '|' + loginUser(env) + '|' + loginPass(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
async function makeSession(env, user) {
  const payload = user + '|' + (Date.now() + 30 * 864e5); // 30 days
  return b64u(enc.encode(payload)) + '.' + (await hmac(env, payload));
}
async function readSession(request, env) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  if (!m) return null;
  const [p64, sig] = m[1].split('.');
  if (!p64 || !sig) return null;
  let payload;
  try { payload = atob(p64.replace(/-/g, '+').replace(/_/g, '/')); } catch { return null; }
  if ((await hmac(env, payload)) !== sig) return null;
  const [user, exp] = payload.split('|');
  if (!(+exp > Date.now()) || user !== loginUser(env)) return null;
  return user;
}
const sameText = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };

async function whoAmI(request, env) {
  let email = (request.headers.get('cf-access-authenticated-user-email') || '').toLowerCase().trim();
  if (!email && env.DEV_USER) email = String(env.DEV_USER).toLowerCase(); // local testing only
  if (!email) { const u = await readSession(request, env); if (u) return { email: u, role: 'admin' }; }
  if (!email) return null;
  const role = list(env.ADMINS).includes(email) ? 'admin' : list(env.VIEWERS).includes(email) ? 'view' : 'staff';
  return { email, role };
}

// A path is "collection/doc" or deeper (even number of segments). Keep it to safe characters.
const okPath = (p) => typeof p === 'string' && p.length <= 400 && /^[\w.~:@+\-]+(\/[\w.~:@+\-]+)*$/.test(p) && p.split('/').length % 2 === 0;
const collOf = (p) => p.split('/').slice(0, -1).join('/');

function canWrite(me, path) {
  if (me.role === 'view') return false;
  if (path.startsWith('settings/')) return me.role === 'admin';
  if (path.startsWith('audit/')) return path === 'audit/' + me.email; // each person writes only their own audit record
  return true;
}

async function putDoc(env, path, data, by) {
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO docs (path, coll, data, deleted, updated_at, updated_by, version) VALUES (?1, ?2, ?3, 0, ?4, ?5, 1)
     ON CONFLICT(path) DO UPDATE SET data = excluded.data, deleted = 0, updated_at = excluded.updated_at, updated_by = excluded.updated_by, version = docs.version + 1`
  ).bind(path, collOf(path), JSON.stringify(data), now, by).run();
  return now;
}

function merge(a, b) {
  const out = Array.isArray(a) || typeof a !== 'object' || a === null ? {} : { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = merge(out[k], v);
    else out[k] = v;
  }
  return out;
}

export async function onRequest({ request, env, params }) {
  if (!env.DB) return json({ error: 'Database not connected. Add a D1 binding named DB to this Pages project.' }, 500);
  const seg = [].concat(params.path || []);
  const route = seg[0] || '';
  const method = request.method;

  if (route === 'login' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    if (!sameText(b.user || '', loginUser(env)) || !sameText(b.password || '', loginPass(env))) {
      await new Promise((r) => setTimeout(r, 800)); // slow down guessing
      return json({ error: 'Wrong username or password.' }, 401);
    }
    const token = await makeSession(env, loginUser(env));
    return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${token}; Path=/; Max-Age=${30 * 86400}; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (route === 'logout' && method === 'POST')
    return new Response('{"ok":true}', { headers: { 'content-type': 'application/json', 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });

  const me = await whoAmI(request, env);
  if (!me) return json({ error: 'login required' }, 401);

  try {
    // Who am I
    if (route === 'me' && method === 'GET') return json(me);

    // Changes since a timestamp (the page polls this). since='' returns everything.
    if (route === 'sync' && method === 'GET') {
      const since = new URL(request.url).searchParams.get('since') || '';
      const { results } = await env.DB.prepare(
        since
          ? 'SELECT path, data, deleted, updated_at FROM docs WHERE updated_at > ?1 ORDER BY updated_at LIMIT 5000'
          : 'SELECT path, data, deleted, updated_at FROM docs WHERE deleted = 0 ORDER BY updated_at LIMIT 50000'
      ).bind(...(since ? [since] : [])).all();
      const now = results.length ? results[results.length - 1].updated_at : since;
      return json({ docs: results.map((r) => ({ path: r.path, deleted: !!r.deleted, data: r.deleted ? null : JSON.parse(r.data) })), cursor: now || '' });
    }

    // Single document: /api/doc/<collection>/<id>
    if (route === 'doc') {
      const path = seg.slice(1).join('/');
      if (!okPath(path)) return json({ error: 'Bad path' }, 400);
      if (method === 'GET') {
        const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?1 AND deleted = 0').bind(path).first();
        return json({ exists: !!r, data: r ? JSON.parse(r.data) : null });
      }
      if (!canWrite(me, path)) return json({ error: 'You do not have permission to change this.' }, 403);
      if (method === 'PUT' || method === 'PATCH') {
        const body = await request.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Body must be an object' }, 400);
        if (JSON.stringify(body).length > 512 * 1024) return json({ error: 'Too large' }, 413);
        let data = body;
        if (method === 'PATCH') {
          const r = await env.DB.prepare('SELECT data FROM docs WHERE path = ?1 AND deleted = 0').bind(path).first();
          if (!r) return json({ error: 'Document does not exist' }, 404);
          data = merge(JSON.parse(r.data), body);
        }
        const at = await putDoc(env, path, data, me.email);
        return json({ ok: true, at, data });
      }
      if (method === 'DELETE') {
        await env.DB.prepare('UPDATE docs SET deleted = 1, updated_at = ?2, updated_by = ?3, version = version + 1 WHERE path = ?1')
          .bind(path, new Date().toISOString(), me.email).run();
        return json({ ok: true });
      }
    }

    // Restore a full backup file downloaded from the portal (owner/editors only).
    if (route === 'import' && method === 'POST') {
      if (me.role !== 'admin') return json({ error: 'Only the owner or an editor can restore a backup.' }, 403);
      const b = await request.json();
      const stmts = [];
      const now = new Date().toISOString();
      const add = (path, data) => {
        if (!okPath(path) || !data || typeof data !== 'object') return;
        stmts.push(env.DB.prepare(
          `INSERT INTO docs (path, coll, data, deleted, updated_at, updated_by, version) VALUES (?1, ?2, ?3, 0, ?4, ?5, 1)
           ON CONFLICT(path) DO UPDATE SET data = excluded.data, deleted = 0, updated_at = excluded.updated_at, updated_by = excluded.updated_by, version = docs.version + 1`
        ).bind(path, collOf(path), JSON.stringify(data), now, me.email));
      };
      for (const c of ['products', 'materials', 'orders', 'customers', 'entries', 'bills'])
        for (const [id, d] of Object.entries(b[c] || {})) add(`${c}/${id}`, d);
      if (b.company && Object.keys(b.company).length) add('settings/company', b.company);
      if (b.settings && Object.keys(b.settings).length) add('settings/main', b.settings);
      // Audit records keep their history but move under a single "imported" record (old ids belong to the old system).
      const items = Object.values(b.audit || {}).flatMap((d) => (d && d.items) || []);
      if (items.length) add('audit/imported', { items });
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
      return json({ ok: true, written: stmts.length });
    }

    return json({ error: 'Not found' }, 404);
  } catch (e) {
    return json({ error: String((e && e.message) || e) }, 500);
  }
}
