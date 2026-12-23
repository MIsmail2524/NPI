'use strict';
/* Owner dashboard: look & brand, connecting RetailOS without editing files,
   and the search in the top bar. Runs the real website against a fake
   RetailOS:  npm test */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'npi-dashboard-'));
const PORT = 4100 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'rtl_dashboard-test-key-0123456789abcdef';
let server;
const received = [];

const fakeServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const send = (code, json) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'unauthorized' });
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/v1/integration/products') {
      return send(200, [{ code: 'NPI-P01', name: 'x', unit: 'pc', retail_price: 95000, wholesale_price: null, stock: 9, active: true },
        { code: 'ELSEWHERE', name: 'y', unit: 'pc', retail_price: 100, wholesale_price: null, stock: 1, active: true }]);
    }
    if (url.pathname === '/v1/integration/orders' && req.method === 'POST') {
      const body = JSON.parse(raw);
      received.push(body);
      return send(201, { reference: body.reference, number: received.length, status: 'open', status_note: null, updated_at: new Date().toISOString() });
    }
    if (url.pathname === '/v1/integration/orders') return send(200, []);
    return send(404, { error: 'not_found' });
  });
});
let fakeUrl = '';

function client() {
  let cookie = ''; let csrf = null;
  const call = async (method, url, body) => {
    const headers = { 'Content-Type': 'application/json', Origin: BASE };
    if (cookie) headers.Cookie = cookie;
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    if (data?.csrf) csrf = data.csrf;
    return { status: res.status, data, text };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), del: (u) => call('DELETE', u), me: () => call('GET', '/api/auth/me') };
}

async function owner() {
  const c = client();
  await c.me();
  const r = await c.post('/api/auth/login', { email: 'boss@shop.test', password: 'Owner2026pass' });
  assert.equal(r.status, 200, r.text);
  return c;
}

async function until(check, what) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

before(async () => {
  await new Promise((r) => fakeServer.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${fakeServer.address().port}`;
  const env = { ...process.env, NPI_DATA_DIR: DATA, PORT: String(PORT), NODE_ENV: 'test', NPI_RATE_MULT: '20',
    NPI_UPLOAD_DIR: path.join(DATA, 'uploads'), RETAILOS_INTERVAL_MS: '300', RETAILOS_CATALOG_MS: '300' };
  for (const k of ['RETAILOS_API_URL', 'RETAILOS_INTEGRATION_KEY', 'RETAILOS_SHOP_CODE', 'RETAILOS_TOKEN_SECRET']) delete env[k];
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/create-owner.js'], {
    cwd: ROOT, env: { ...env, OWNER_EMAIL: 'boss@shop.test', OWNER_NAME: 'Boss', OWNER_PASSWORD: 'Owner2026pass' }, stdio: 'ignore'
  });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  server.stderr.on('data', (d) => { stderr += d; });
  // Test files run side by side, so a busy machine may need a while.
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`${BASE}/api/store`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start: ${stderr.slice(-2000)}`);
});
after(() => { server?.kill(); fakeServer.close(); fs.rmSync(DATA, { recursive: true, force: true }); });

test('any shop can set its own name, logo, colour and words', async () => {
  const boss = await owner();
  for (const [body, field] of [
    [{ brand_color: 'blue' }, 'brand_color'],
    [{ brand_color: '#12345' }, 'brand_color'],
    [{ logo_url: 'javascript:alert(1)' }, null],
    [{ logo_url: 'http://insecure.example/logo.png' }, null],
    [{ logo_url: '/img/../../server/db.js' }, null]
  ]) {
    const r = await boss.put('/api/admin/settings', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    if (field) assert.equal(r.data.field, field);
  }
  const r = await boss.put('/api/admin/settings', {
    store_name: 'Ali Hardware', tagline: 'Taps, pipes and paint', brand_color: '#2563EB', product_noun: 'products',
    search_hint: 'Search taps…', feature_lab: false, feature_finder: false, logo_url: '/img/npi-logo.webp'
  });
  assert.equal(r.status, 200, r.text);
  const store = await (await fetch(`${BASE}/api/store`)).json();
  assert.equal(store.settings.store_name, 'Ali Hardware');
  assert.equal(store.settings.brand_color, '#2563EB');
  assert.equal(store.settings.product_noun, 'products');
  assert.equal(store.settings.feature_lab, '0');
  assert.equal(store.settings.feature_videos, '1');
  // Customers cannot change the look.
  const cust = client();
  await cust.me();
  await cust.post('/api/auth/register', { name: 'Ali', email: 'ali@example.com', password: 'Customer2026x' });
  assert.equal((await cust.put('/api/admin/settings', { store_name: 'Hacked' })).status, 403);
});

test('the owner connects RetailOS from the dashboard, and the key stays secret', async () => {
  const boss = await owner();
  let r = await boss.get('/api/admin/retailos');
  assert.equal(r.data.enabled, false);
  assert.equal(r.data.source, 'settings');

  // Wrong key, plain-HTTP address, bad shop code.
  r = await boss.post('/api/admin/retailos/test', { url: fakeUrl, shop: 'ali-hardware', key: 'rtl_wrong-key-0000000000000000000000' });
  assert.equal(r.data.ok, false);
  assert.match(r.data.problem, /did not accept/);
  r = await boss.post('/api/admin/retailos/test', { url: 'http://api.example.com', shop: 'ali-hardware', key: KEY });
  assert.equal(r.status, 400);
  r = await boss.post('/api/admin/retailos/test', { url: fakeUrl, shop: "x'; drop", key: KEY });
  assert.equal(r.status, 400);
  r = await boss.put('/api/admin/retailos', { url: fakeUrl, shop: 'ali-hardware', key: 'rtl_wrong-key-0000000000000000000000' });
  assert.equal(r.status, 400, 'a key that does not work is not saved');

  r = await boss.post('/api/admin/retailos/test', { url: fakeUrl, shop: 'ali-hardware', key: KEY });
  assert.deepEqual(r.data, { ok: true, products: 2, matched: 1 });
  r = await boss.put('/api/admin/retailos', { url: fakeUrl, shop: 'Ali-Hardware', key: KEY, syncPrices: false });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.enabled, true);
  assert.equal(r.data.shop, 'ali-hardware');
  assert.equal(r.data.keyHint, KEY.slice(-4));

  // The key never comes back, not even to the owner, and is not stored in clear.
  for (const url of ['/api/admin/retailos', '/api/admin/settings', '/api/store', '/api/admin/dashboard']) {
    const res = await boss.get(url);
    assert.ok(!res.text.includes(KEY), url);
    assert.ok(!res.text.includes('retailos_key_enc'), url);
  }
  const db = new (require('node:sqlite').DatabaseSync)(path.join(DATA, 'npi.sqlite'));
  const sealed = db.prepare("SELECT value FROM settings WHERE key = 'retailos_key_enc'").get().value;
  assert.ok(!sealed.includes(KEY));
  const mode = fs.statSync(path.join(DATA, 'secret.key')).mode & 0o777;
  assert.equal(mode, 0o600);

  // Saving again without a key keeps the saved one.
  r = await boss.put('/api/admin/retailos', { url: fakeUrl, shop: 'ali-hardware', syncPrices: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.syncPrices, true);

  // Stock and orders now flow.
  await until(() => db.prepare("SELECT stock FROM products WHERE sku = 'NPI-P01'").get().stock === 9, 'stock sync');
  const buyer = client();
  await buyer.me();
  await buyer.post('/api/auth/register', { name: 'Buyer', email: 'buyer@example.com', password: 'Buyer2026xx' });
  const pid = db.prepare("SELECT id FROM products WHERE sku = 'NPI-P01'").get().id;
  const order = await buyer.post('/api/orders', { items: [{ productId: pid, qty: 1 }], name: 'Buyer', phone: '03001234567', city: 'Sargodha', address: 'Street 1', payment: 'cod' });
  assert.equal(order.status, 201, order.text);
  await until(() => received.some((o) => o.reference === order.data.code), 'order sent');

  // Search finds the order, the product and the customer.
  r = await boss.get(`/api/admin/search?q=${encodeURIComponent(order.data.code.slice(0, 8))}`);
  assert.equal(r.data.orders[0].code, order.data.code);
  r = await boss.get('/api/admin/search?q=screwdriver');
  assert.ok(r.data.products.length > 0);
  r = await boss.get('/api/admin/search?q=buyer');
  assert.equal(r.data.customers[0].email, 'buyer@example.com');
  r = await boss.get(`/api/admin/search?q=${encodeURIComponent("%' OR 1=1 --")}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.customers.length, 0);
  assert.equal((await buyer.get('/api/admin/search?q=buyer')).status, 403);
  assert.equal((await buyer.get('/api/admin/retailos')).status, 403);

  // Disconnect.
  r = await boss.del('/api/admin/retailos');
  assert.equal(r.data.enabled, false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'retailos_%'").get().n, 0);
  db.close();
});
