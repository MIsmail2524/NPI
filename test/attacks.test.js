'use strict';
/* Attack tests: injection, other people's data, mass assignment, prototype pollution,
   path traversal, tampering, oversized input, enumeration and cookie flags.
   Runs a real server on a throwaway database:  npm test */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'npi-test-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const ENV = { ...process.env, NPI_DATA_DIR: DATA, PORT: String(PORT), NODE_ENV: 'test', NPI_RATE_MULT: '20', NPI_UPLOAD_DIR: path.join(DATA, 'uploads') };
let server;

/** Tiny cookie-keeping client that behaves like a browser on our origin. */
function client() {
  let cookie = ''; let csrf = null;
  const call = async (method, url, body, { noCsrf = false, origin = BASE } = {}) => {
    const headers = { 'Content-Type': 'application/json', Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (csrf && !noCsrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const set = res.headers.getSetCookie?.() || [];
    for (const c of set) { const kv = c.split(';')[0]; if (kv.endsWith('=')) cookie = ''; else cookie = kv; }
    let data = null; try { data = await res.json(); } catch { /* not json */ }
    if (data?.csrf) csrf = data.csrf;
    return { status: res.status, data, headers: res.headers };
  };
  const upload = async (buf, name) => {
    const fd = new FormData(); fd.append('file', new Blob([buf]), name);
    const res = await fetch(`${BASE}/api/admin/uploads`, { method: 'POST', body: fd, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, Origin: BASE } });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { upload, get: (u, o) => call('GET', u, undefined, o), post: (u, b, o) => call('POST', u, b, o), put: (u, b, o) => call('PUT', u, b, o), patch: (u, b, o) => call('PATCH', u, b, o), del: (u, o) => call('DELETE', u, undefined, o), me: () => call('GET', '/api/auth/me') };
}

before(async () => {
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/create-owner.js'], {
    cwd: ROOT, env: { ...ENV, OWNER_EMAIL: 'boss@npi.test', OWNER_NAME: 'Boss', OWNER_PASSWORD: 'Owner2026pass' }, stdio: 'ignore'
  });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (d) => { stderr += d; });
  // Test files run side by side, so a busy machine may need a while.
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`${BASE}/api/store`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start: ${stderr.slice(-2000)}`);
});
after(() => { server?.kill(); fs.rmSync(DATA, { recursive: true, force: true }); });


async function customer(email) {
  const c = client();
  await c.me();
  const r = await c.post('/api/auth/register', { name: 'Test Buyer', email, password: 'Buyer2026x' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return c;
}

test('SQL injection in search, filters, slugs and codes changes nothing', async () => {
  const payloads = ["' OR 1=1 --", '" OR ""="', "1; DROP TABLE users; --", "%' UNION SELECT password_hash FROM users --", '\\', '%%', '_'];
  const total = (await (await fetch(`${BASE}/api/products`)).json()).total;
  for (const p of payloads) {
    const q = encodeURIComponent(p);
    for (const url of [`/api/products?q=${q}`, `/api/products?category=${q}`, `/api/products?sort=${q}`, `/api/products/${q}`]) {
      const res = await fetch(BASE + url);
      assert.ok(res.status < 500, `${url} gave ${res.status}`);
      const text = await res.text();
      assert.doesNotMatch(text, /scrypt\$/, `${url} leaked a password hash`);
    }
  }
  // Still every product, and users still there (login works).
  assert.equal((await (await fetch(`${BASE}/api/products`)).json()).total, total);
  const boss = client();
  assert.equal((await boss.post('/api/auth/login', { email: 'boss@npi.test', password: 'Owner2026pass' })).status, 200);
  const c = await customer('sqli@example.com');
  assert.equal((await c.get(`/api/orders/${encodeURIComponent("x' OR '1'='1")}`)).status, 404);
});

test('a customer cannot cancel or see someone else\'s order', async () => {
  const a = await customer('owner-of-order@example.com');
  const { data: { products } } = await a.get('/api/products?sort=name');
  const p = products.find((x) => x.stock.status === 'in');
  const order = await a.post('/api/orders', {
    items: [{ productId: p.id, qty: 1 }], name: 'A', phone: '03001234567', city: 'Lahore', address: 'Shop 1', payment: 'cod'
  });
  assert.equal(order.status, 201, JSON.stringify(order.data));
  const b = await customer('attacker@example.com');
  assert.equal((await b.post(`/api/orders/${order.data.code}/cancel`, {})).status, 404);
  assert.equal((await b.get('/api/orders')).data.orders.length, 0);
  const mine = await a.get(`/api/orders/${order.data.code}`);
  assert.equal(mine.data.order.status, 'pending');
});

test('registering or editing a profile cannot make you the owner', async () => {
  const c = client();
  await c.me();
  const r = await c.post('/api/auth/register', { name: 'Sneaky', email: 'sneaky@example.com', password: 'Sneaky2026x', role: 'owner', id: 1, disabled: 0 });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'customer');
  await c.put('/api/auth/profile', { name: 'Sneaky', role: 'owner' });
  assert.equal((await c.me()).data.user.role, 'customer');
  assert.equal((await c.get('/api/admin/products')).status, 403);
});

test('prototype pollution in a request body has no effect', async () => {
  const c = client();
  await c.me();
  const raw = '{"name":"Proto","email":"proto@example.com","password":"Proto2026xx","__proto__":{"role":"owner","isAdmin":true},"constructor":{"prototype":{"role":"owner"}}}';
  const res = await fetch(`${BASE}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE, Cookie: '' }, body: raw });
  assert.ok(res.status === 201 || res.status === 403, `got ${res.status}`);
  assert.equal({}.role, undefined);
  assert.equal({}.isAdmin, undefined);
  const anon = client();
  assert.equal((await anon.get('/api/admin/products')).status, 401);
});

test('paths cannot climb out of the uploads folder', async () => {
  for (const p of ['/uploads/../data/npi.db', '/uploads/%2e%2e/%2e%2e/package.json', '/uploads/..%2f..%2fserver%2fsecurity.js', '/uploads/....//....//package.json', '/%2e%2e/package.json']) {
    const res = await fetch(BASE + p);
    const body = await res.text();
    assert.ok(res.status === 404 || res.status === 400 || res.status === 403 || !/"name":\s*"npi|scrypt|require\(/.test(body), `${p} → ${res.status}`);
    assert.doesNotMatch(body, /SQLite format 3|"dependencies"|scryptSync/, `${p} leaked a file`);
  }
});

test('quantities and prices cannot be tampered with', async () => {
  const c = await customer('tamper@example.com');
  const { data: { products } } = await c.get('/api/products?sort=name');
  const p = products.find((x) => x.stock.status === 'in');
  for (const qty of [-1, 0, 1.5, 'abc', 1e12, null]) {
    const r = await c.post('/api/orders', { items: [{ productId: p.id, qty }], name: 'T', phone: '03001234567', city: 'Lahore', address: 'Shop 1', payment: 'cod' });
    assert.ok(r.status >= 400 && r.status < 500, `qty ${qty} gave ${r.status}`);
  }
  const q = await c.post('/api/cart/quote', { items: [{ productId: p.id, qty: 1, price: 1, discount: 99999999 }] });
  assert.equal(q.status, 200);
  assert.ok(q.data.subtotal >= p.pricing.price, 'client price or discount was trusted');
  // A payment method that does not exist is refused or replaced.
  const r = await c.post('/api/orders', { items: [{ productId: p.id, qty: 1 }], name: 'T', phone: '03001234567', city: 'Lahore', address: 'Shop 1', payment: 'free' });
  assert.ok(r.status === 201 || r.status === 400);
  if (r.status === 201) assert.ok(r.data.total >= p.pricing.price);
});

test('oversized and malformed bodies are refused cleanly', async () => {
  const big = JSON.stringify({ name: 'x'.repeat(300_000), email: 'big@example.com', password: 'Big2026xxxx' });
  const res = await fetch(`${BASE}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: big });
  assert.equal(res.status, 413);
  const bad = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: '{"email": ' });
  assert.ok(bad.status === 400 || bad.status === 403, `got ${bad.status}`);
  assert.doesNotMatch(await bad.text(), /at .*\.js:\d+/, 'stack trace leaked');
  const c = await customer('long@example.com');
  const msg = await c.post('/api/contact', { name: 'X', email: 'x@example.com', body: 'y'.repeat(5000) });
  assert.equal(msg.status, 400);
});

test('login gives the same answer for unknown and known emails', async () => {
  const a = client(); await a.me();
  const b = client(); await b.me();
  const unknown = await a.post('/api/auth/login', { email: 'nobody-here@example.com', password: 'Wrong2026xx' });
  const known = await b.post('/api/auth/login', { email: 'boss@npi.test', password: 'Wrong2026xx' });
  assert.equal(unknown.status, 401);
  assert.equal(known.status, 401);
  assert.equal(unknown.data.error, known.data.error);
});

test('session cookie is HttpOnly and SameSite', async () => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email: 'boss@npi.test', password: 'Owner2026pass' })
  });
  const set = (res.headers.getSetCookie?.() || []).join('\n');
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Lax|SameSite=Strict/i);
});

test('stored text comes back as data, never as a page', async () => {
  const c = await customer('xss@example.com');
  const payload = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  await c.put('/api/auth/profile', { name: payload });
  const me = await fetch(`${BASE}/api/auth/me`, { headers: { Cookie: '' } });
  assert.match(me.headers.get('content-type') || '', /application\/json/);
  const r = await c.post('/api/contact', { name: payload, email: 'x@example.com', body: payload });
  assert.ok(r.status === 201 || r.status === 400);
  // JSON responses are not sniffed as HTML.
  assert.equal(me.headers.get('x-content-type-options'), 'nosniff');
});
