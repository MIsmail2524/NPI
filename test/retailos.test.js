'use strict';
/* RetailOS connection: orders go to the shop's system, order steps and
   stock come back, and customers link their shop account with a WhatsApp
   code. Runs the real website against a fake RetailOS:  npm test */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'npi-retailos-'));
const PORT = 4000 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const KEY = 'rtl_test-integration-key-0123456789';
const CUSTOMER_TOKEN = 'customer-session-token-abcdef';
let server;

/* ---------- fake RetailOS ---------- */
const fake = {
  orders: [],          // website orders received
  status: 'open',      // step RetailOS reports for every order
  stock: 3,            // stock for NPI-P01
  codes: [],           // customer code requests
  logouts: 0,
  failNextOrder: false,
  url: ''
};
const statement = { name: 'Ali Raza', shop_name: 'NPI Shop', balance: 30000, wholesale: false, entries: [], plans: [] };
const fakeServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    const auth = req.headers.authorization || '';
    const send = (code, json) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(json === undefined ? '' : JSON.stringify(json)); };
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/v1/integration/')) {
      if (auth !== `Bearer ${KEY}`) return send(401, { error: 'unauthorized' });
      if (url.pathname === '/v1/integration/orders' && req.method === 'POST') {
        if (fake.failNextOrder) { fake.failNextOrder = false; return send(500, { error: 'internal' }); }
        fake.orders.push(body);
        return send(201, { reference: body.reference, number: fake.orders.length, status: 'open', status_note: null, updated_at: new Date().toISOString() });
      }
      if (url.pathname === '/v1/integration/orders') {
        const refs = (url.searchParams.get('references') || '').split(',');
        return send(200, fake.orders.filter((o) => refs.includes(o.reference)).map((o, i) => ({
          reference: o.reference, number: i + 1, status: fake.status, status_note: fake.status === 'dispatched' ? 'Loader, driver Aslam' : null, updated_at: new Date().toISOString()
        })));
      }
      if (url.pathname === '/v1/integration/products') {
        return send(200, [{ code: 'NPI-P01', name: 'x', category: null, unit: 'pc', retail_price: 99900, wholesale_price: null, stock: fake.stock, active: true },
          { code: 'NOT-ON-WEBSITE', name: 'y', category: null, unit: 'pc', retail_price: 100, wholesale_price: null, stock: 5, active: true }]);
      }
    }
    if (url.pathname === '/v1/customer/code') { fake.codes.push(body); return send(202); }
    if (url.pathname === '/v1/customer/login') {
      if (body.code !== '123456' || body.shop_code !== 'npi-shop') return send(401, { error: 'invalid_credentials' });
      return send(200, { access_token: CUSTOMER_TOKEN, expires_in: 2592000, customer_id: 'c1', name: 'Ali Raza', shop_name: 'NPI Shop' });
    }
    if (url.pathname.startsWith('/v1/customer/')) {
      if (auth !== `Bearer ${CUSTOMER_TOKEN}`) return send(401, { error: 'unauthorized' });
      if (url.pathname === '/v1/customer/logout') { fake.logouts += 1; return send(204); }
      if (url.pathname === '/v1/customer/statement') return send(200, statement);
      if (url.pathname === '/v1/customer/bills') {
        return send(200, [{ id: 'b1', number: 'D01-000002', occurred_at: '2027-01-12T10:00:00Z', total: 50000, discount: 0, paid_at_sale: 0, on_account: 50000, remaining: 30000,
          lines: [{ description: 'Door hinge', quantity: 2, unit: 'pc', unit_price: 25000, amount: 50000 }] }]);
      }
      if (url.pathname === '/v1/customer/payments') return send(200, [{ id: 'p1', occurred_at: '2027-01-14T10:00:00Z', amount: 20000, method: 'cash', received_by: 'Bilal', reversed: false }]);
      if (url.pathname === '/v1/customer/orders') return send(200, [{ id: 'o1', number: 7, status: 'dispatched', status_note: 'Loader', channel: 'website', created_at: '2027-01-15T10:00:00Z', lines: [] }]);
    }
    return send(404, { error: 'not_found' });
  });
});

function client() {
  let cookie = ''; let csrf = null;
  const call = async (method, url, body, { noCsrf = false } = {}) => {
    const headers = { 'Content-Type': 'application/json', Origin: BASE };
    if (cookie) headers.Cookie = cookie;
    if (csrf && !noCsrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const res = await fetch(BASE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of res.headers.getSetCookie?.() || []) { const kv = c.split(';')[0]; cookie = kv.endsWith('=') ? '' : kv; }
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not json */ }
    if (data?.csrf) csrf = data.csrf;
    return { status: res.status, data, text };
  };
  return { get: (u) => call('GET', u), post: (u, b, o) => call('POST', u, b, o), me: () => call('GET', '/api/auth/me') };
}

async function customer(email) {
  const c = client();
  await c.me();
  const r = await c.post('/api/auth/register', { name: 'Ali Raza', email, password: 'Customer2026x', phone: '03007778889' });
  assert.equal(r.status, 201, r.text);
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
  fake.url = `http://127.0.0.1:${fakeServer.address().port}`;
  const env = {
    ...process.env, NPI_DATA_DIR: DATA, PORT: String(PORT), NODE_ENV: 'test', NPI_RATE_MULT: '20', NPI_UPLOAD_DIR: path.join(DATA, 'uploads'),
    RETAILOS_API_URL: fake.url, RETAILOS_INTEGRATION_KEY: KEY, RETAILOS_SHOP_CODE: 'NPI-Shop',
    RETAILOS_INTERVAL_MS: '300', RETAILOS_CATALOG_MS: '300'
  };
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/create-owner.js'], {
    cwd: ROOT, env: { ...env, OWNER_EMAIL: 'boss@npi.test', OWNER_NAME: 'Boss', OWNER_PASSWORD: 'Owner2026pass' }, stdio: 'ignore'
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

test('stock comes from RetailOS by SKU', async () => {
  await until(async () => {
    const { products } = await (await fetch(`${BASE}/api/products?q=NPI-P01`)).json();
    const p = products.find((x) => x.sku === 'NPI-P01');
    return p && p.stock.status === 'low' && p.stock.left === 3; // exact count shown only when low
  }, 'stock sync');
});

test('website orders reach RetailOS once and its steps come back', async () => {
  fake.stock = 50;
  await until(async () => {
    const { products } = await (await fetch(`${BASE}/api/products?q=NPI-P01`)).json();
    return products.find((x) => x.sku === 'NPI-P01')?.stock.status === 'in';
  }, 'restock');
  const c = await customer('ali@example.com');
  const { data: { products } } = await c.get('/api/products?q=NPI-P01');
  const p = products.find((x) => x.sku === 'NPI-P01');
  fake.failNextOrder = true; // RetailOS hiccup: the order must still arrive later
  const order = await c.post('/api/orders', {
    items: [{ productId: p.id, qty: 2 }], name: 'Ali Raza', phone: '0300-7778889', city: 'Sargodha', address: 'Street 1', payment: 'cod', notes: 'Ring the bell'
  });
  assert.equal(order.status, 201, order.text);
  const code = order.data.code;

  // The first try failed; the owner dashboard says so, then the retry lands.
  const boss = client();
  await boss.post('/api/auth/login', { email: 'boss@npi.test', password: 'Owner2026pass' });
  await until(async () => (await boss.get('/api/admin/dashboard')).data.retailos.failing.length === 1, 'failure shown');
  const db = new (require('node:sqlite').DatabaseSync)(path.join(DATA, 'npi.sqlite'));
  db.prepare('UPDATE retailos_orders SET next_try_at = 0').run();
  await until(() => fake.orders.length === 1, 'order pushed');
  const sent = fake.orders[0];
  assert.equal(sent.reference, code);
  assert.deepEqual(sent.lines, [{ code: 'NPI-P01', quantity: 2 }]);
  assert.equal(sent.customer.phone, '0300-7778889'); // RetailOS matches on the digits
  assert.match(sent.note, /Ring the bell/);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(fake.orders.length, 1, 'sent only once');

  fake.status = 'dispatched';
  await until(async () => (await c.get(`/api/orders/${code}`)).data.order.status === 'shipped', 'status shipped');
  fake.status = 'delivered';
  await until(async () => (await c.get(`/api/orders/${code}`)).data.order.status === 'delivered', 'status delivered');
  db.close();
});

test('customers link their shop account with a WhatsApp code', async () => {
  const c = await customer('linker@example.com');
  let r = await c.get('/api/shop-account');
  assert.deepEqual(r.data, { available: true, linked: false, phone: '03007778889' });

  // CSRF and login are required.
  assert.equal((await c.post('/api/shop-account/code', { phone: '03007778889' }, { noCsrf: true })).status, 403);
  const anon = client();
  await anon.me();
  assert.equal((await anon.get('/api/shop-account')).status, 401);

  r = await c.post('/api/shop-account/code', { phone: '03007778889' });
  assert.equal(r.status, 202);
  assert.deepEqual(fake.codes.at(-1), { shop_code: 'npi-shop', phone: '03007778889' });

  for (const bad of ['12345', 'abcdef', '1234567']) {
    assert.equal((await c.post('/api/shop-account/link', { phone: '03007778889', code: bad })).status, 400, bad);
  }
  r = await c.post('/api/shop-account/link', { phone: '03007778889', code: '654321' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /not right/);
  r = await c.post('/api/shop-account/link', { phone: '03007778889', code: '123456' });
  assert.equal(r.status, 200, r.text);

  r = await c.get('/api/shop-account');
  assert.equal(r.data.linked, true);
  assert.equal(r.data.statement.balance, 30000);
  assert.equal(r.data.bills[0].remaining, 30000);
  assert.equal(r.data.payments[0].received_by, 'Bilal');
  assert.equal(r.data.orders[0].status, 'dispatched');
  // Neither the customer token nor the integration key reaches the browser.
  assert.ok(!r.text.includes(CUSTOMER_TOKEN));
  assert.ok(!r.text.includes(KEY));

  // Stored encrypted.
  const db = new (require('node:sqlite').DatabaseSync)(path.join(DATA, 'npi.sqlite'));
  const row = db.prepare('SELECT token_enc FROM retailos_links').get();
  assert.ok(row && !row.token_enc.includes(CUSTOMER_TOKEN));
  db.close();

  // Another website customer sees nothing of it.
  const other = await customer('other@example.com');
  assert.equal((await other.get('/api/shop-account')).data.linked, false);

  // Disconnect signs out of RetailOS too.
  assert.equal((await c.post('/api/shop-account/unlink', {})).status, 200);
  assert.equal(fake.logouts, 1);
  assert.equal((await c.get('/api/shop-account')).data.linked, false);
});

test('only HTTPS or this machine may be the RetailOS address', () => {
  process.env.NPI_DATA_DIR = path.join(DATA, 'unit');
  const R = require('../server/retailos.js');
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { RETAILOS_INTEGRATION_KEY: KEY, RETAILOS_SHOP_CODE: 'x' });
    for (const [url, ok] of [['https://api.shop.pk', true], ['http://127.0.0.1:8080', true], ['http://localhost:8080', true],
      ['http://api.shop.pk', false], ['http://127.0.0.1.evil.pk', false], ['ftp://x', false], ['', false]]) {
      process.env.RETAILOS_API_URL = url;
      assert.equal(R.enabled(), ok, url);
    }
    process.env.RETAILOS_API_URL = 'https://api.shop.pk';
    process.env.RETAILOS_INTEGRATION_KEY = 'not-a-key';
    assert.equal(R.enabled(), false);
    // Sealed tokens round-trip and are tamper-evident.
    process.env.RETAILOS_INTEGRATION_KEY = KEY;
    const sealed = R._seal('secret-token');
    assert.equal(R._open(sealed), 'secret-token');
    assert.equal(R._open(`${sealed.slice(0, -2)}AA`), null);
  } finally {
    process.env = saved;
  }
});
