// AP Tools portal API — Cloudflare Pages Function backed by a D1 database bound as `DB`.
// Data is stored as JSON documents addressed by path ("collection/id"), the same shape the portal page uses.
//
// Who is who: Cloudflare Access sits in front of the whole site and passes the signed-in email
// in the `cf-access-authenticated-user-email` header.
//   ADMINS  (env, comma-separated emails) — owner/editors: everything, incl. settings and restore.
//   VIEWERS (env, comma-separated emails) — read only.
//   anyone else let in by Access — staff: daily entries, orders, bills, customers, materials.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const list = (v) => String(v || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

function whoAmI(request, env) {
  let email = (request.headers.get('cf-access-authenticated-user-email') || '').toLowerCase().trim();
  if (!email && env.DEV_USER) email = String(env.DEV_USER).toLowerCase(); // local testing only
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
  const me = whoAmI(request, env);
  if (!me) return json({ error: 'Not signed in. Turn on Cloudflare Access for this site.' }, 401);

  const seg = [].concat(params.path || []);
  const route = seg[0] || '';
  const method = request.method;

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
