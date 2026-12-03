// Standalone mode: the page talks to this site's own /api (Cloudflare D1) instead of claude.ai.
// Provides the same small interface the page already uses: claude.use('db' | 'user' | 'downloads').
window.__standalone = true;
window.claude = (() => {
  const cache = new Map();            // path -> data
  const listeners = new Set();        // { type: 'col' | 'doc', path, cb, err }
  let cursor = '', started = false, startP = null, meP = null;
  const POLL_MS = 15000;

  async function api(method, url, body) {
    const r = await fetch('/api/' + url, {
      method, credentials: 'same-origin',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(j.error || 'Server error ' + r.status);
      e.code = r.status === 403 ? 'invalid_argument' : r.status === 401 ? 'revoked' : 'unavailable';
      throw e;
    }
    return j;
  }
  const parent = (p) => p.slice(0, p.lastIndexOf('/'));
  const meta = { fromCache: false, hasPendingWrites: false };
  const snapDoc = (p) => { const d = cache.get(p); return { id: p.split('/').pop(), exists: d !== undefined, data: () => d, metadata: meta }; };
  const snapCol = (c) => {
    const docs = [];
    for (const [p, d] of cache) if (parent(p) === c) docs.push({ id: p.slice(p.lastIndexOf('/') + 1), exists: true, data: () => d, metadata: meta });
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta };
  };
  function notify(paths) {
    for (const l of listeners) {
      if (paths && !paths.some((p) => (l.type === 'doc' ? p === l.path : parent(p) === l.path))) continue;
      try { l.cb(l.type === 'doc' ? snapDoc(l.path) : snapCol(l.path)); } catch (e) { console.error(e); }
    }
  }
  async function sync() {
    try {
      const r = await api('GET', 'sync?since=' + encodeURIComponent(cursor));
      const changed = [];
      for (const d of r.docs) {
        const before = cache.has(d.path) ? JSON.stringify(cache.get(d.path)) : null;
        if (d.deleted) cache.delete(d.path); else cache.set(d.path, d.data);
        const after = cache.has(d.path) ? JSON.stringify(cache.get(d.path)) : null;
        if (before !== after) changed.push(d.path);
      }
      cursor = r.cursor || cursor;
      if (!started) { started = true; notify(null); } else if (changed.length) notify(changed);
    } catch (e) {
      if (!started) for (const l of listeners) if (l.err) l.err(e);
    }
  }
  function start() {
    if (startP) return startP;
    startP = sync().then(() => {
      setInterval(() => { if (!document.hidden) sync(); }, POLL_MS);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
    });
    return startP;
  }
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const docRef = (p) => ({
    id: p.split('/').pop(), path: p,
    get: async () => { await start(); return snapDoc(p); },
    set: async (d) => { const r = await api('PUT', 'doc/' + p, d); cache.set(p, r.data); notify([p]); },
    update: async (d) => { const r = await api('PATCH', 'doc/' + p, d); cache.set(p, r.data); notify([p]); },
    delete: async () => { await api('DELETE', 'doc/' + p); cache.delete(p); notify([p]); },
    onSnapshot: (cb, err) => { const l = { type: 'doc', path: p, cb, err }; listeners.add(l); start(); if (started) setTimeout(() => cb(snapDoc(p))); return () => listeners.delete(l); },
    collection: (c) => colRef(p + '/' + c),
  });
  const colRef = (c) => {
    const ref = {
      path: c,
      doc: (id) => docRef(c + '/' + (id || rid())),
      add: async (d) => { const r = docRef(c + '/' + rid()); await r.set(d); return r; },
      get: async () => { await start(); return snapCol(c); },
      onSnapshot: (cb, err) => { const l = { type: 'col', path: c, cb, err }; listeners.add(l); start(); if (started) setTimeout(() => cb(snapCol(c))); return () => listeners.delete(l); },
      where: () => ref, orderBy: () => ref, limit: () => ref,
    };
    return ref;
  };
  const db = { doc: docRef, collection: colRef };
  const me = () => meP || (meP = api('GET', 'me'));
  const user = {
    id: async () => (await me()).email,
    me: async () => ({ id: (await me()).email }),
    can: async () => (await me()).role !== 'view',
    canEdit: async () => (await me()).role === 'admin',
    isOwner: async () => (await me()).role === 'admin',
    profiles: async (ids) => Object.fromEntries((ids || []).map((i) => [i, { name: String(i).split('@')[0] }])),
  };
  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return { status: 'saved' };
    },
  };
  const restore = async (backup) => { const r = await api('POST', 'import', backup); cursor = ''; await sync(); notify(null); return r; };
  // Login: if the server says "login required", show a sign-in box and wait until it succeeds.
  let loginP = null;
  function showLogin() {
    return new Promise((resolve) => {
      const box = document.createElement('div');
      box.id = 'loginbox';
      box.innerHTML = `<form style="background:var(--bg,#fff);color:var(--ink,#111);border-radius:12px;padding:26px;width:min(360px,92vw);box-shadow:0 10px 40px rgb(0 0 0/.25)">
        <h2 style="margin:0 0 4px;font-family:'Barlow Condensed',sans-serif">AP Tools portal</h2><p style="margin:0 0 16px;color:#666">Sign in to continue</p>
        <label style="display:block;font-size:14px;color:#555">Username<input name="u" autocomplete="username" required style="margin-top:4px"></label>
        <label style="display:block;font-size:14px;color:#555;margin-top:10px">Password<input name="p" type="password" autocomplete="current-password" required style="margin-top:4px"></label>
        <p class="err" style="color:#b3261e;min-height:20px;margin:8px 0"></p>
        <button class="btn" style="width:100%">Sign in</button></form>`;
      Object.assign(box.style, { position: 'fixed', inset: '0', background: 'rgb(0 0 0/.45)', display: 'grid', placeItems: 'center', zIndex: 20 });
      document.body.append(box);
      const f = box.querySelector('form');
      f.u.focus();
      f.onsubmit = async (e) => {
        e.preventDefault();
        f.querySelector('.err').textContent = '';
        try { await api('POST', 'login', { user: f.u.value.trim(), password: f.p.value }); box.remove(); resolve(); }
        catch (x) { f.querySelector('.err').textContent = x.message || 'Could not sign in.'; f.p.value = ''; f.p.focus(); }
      };
    });
  }
  async function ensureLogin() {
    if (loginP) return loginP;
    loginP = (async () => {
      for (;;) {
        try { await api('GET', 'me'); return; }
        catch (e) { if (e.code !== 'revoked') throw e; await showLogin(); meP = null; }
      }
    })();
    return loginP;
  }
  const logout = async () => { try { await api('POST', 'logout'); } catch (e) {} location.reload(); };
  // a small "Log out" link in the header nav
  addEventListener('DOMContentLoaded', () => { const nav = document.querySelector('nav'); if (nav) { const a = document.createElement('a'); a.href = '#'; a.textContent = 'Log out'; a.style.marginLeft = 'auto'; a.onclick = (e) => { e.preventDefault(); logout(); }; nav.append(a); } });
  const caps = { db, user, downloads };
  return { use: async (name) => { await ensureLogin(); return caps[name] || null; }, restore, logout };
})();
