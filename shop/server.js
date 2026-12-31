// Local prototype server. Do not expose it to an untrusted network.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto');
const { promisify } = require('node:util');
const catalog = require('./catalog');
const { createStripePayments } = require('./stripe-payments');
const deriveKey = promisify(scrypt);
const sessionDuration = 24 * 60 * 60 * 1000;
const assets = new Map([
  ['/shop/', ['index.html', 'text/html; charset=utf-8']],
  ['/shop/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/shop/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/shop/catalog.js', ['catalog.js', 'text/javascript; charset=utf-8']],
  ['/shop/store.js', ['store.js', 'text/javascript; charset=utf-8']],
  ['/shop/style.css', ['style.css', 'text/css; charset=utf-8']]
]);

function createShopServer(dbPath, { payments = null, searchIndexEnabled = true } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS test_payments (request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, user_id INTEGER, total_cents INTEGER NOT NULL, items TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL, city TEXT NOT NULL, stripe_session_id TEXT UNIQUE, checkout_url TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS demo_orders (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL, city TEXT NOT NULL, items TEXT NOT NULL, total_cents INTEGER NOT NULL, created_at INTEGER NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, shop TEXT NOT NULL, price_cents INTEGER NOT NULL,
    category TEXT NOT NULL, tag TEXT NOT NULL, image TEXT NOT NULL, search_text TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS products_category_id ON products(category, id);`);
  db.exec('CREATE TABLE IF NOT EXISTS catalog_meta (name TEXT PRIMARY KEY, value INTEGER NOT NULL)');
  let hasSearchIndex = false;
  if (searchIndexEnabled) {
    try {
      db.exec("CREATE VIRTUAL TABLE temp.search_probe USING fts5(value, tokenize='trigram')");
      db.exec('DROP TABLE temp.search_probe');
      hasSearchIndex = true;
    } catch (error) {
      if (!/no such module: fts5|no such tokenizer: trigram/i.test(error.message)) throw error;
    }
  }
  if (hasSearchIndex) {
    const needsRebuild = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='products_fts'").get() ||
      db.prepare("SELECT value FROM catalog_meta WHERE name='search_dirty'").get()?.value === 1;
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(search_text, content='products', content_rowid='id', tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS products_ai AFTER INSERT ON products BEGIN INSERT INTO products_fts(rowid, search_text) VALUES (new.id, new.search_text); END;
      CREATE TRIGGER IF NOT EXISTS products_ad AFTER DELETE ON products BEGIN INSERT INTO products_fts(products_fts, rowid, search_text) VALUES('delete', old.id, old.search_text); END;
      CREATE TRIGGER IF NOT EXISTS products_au AFTER UPDATE ON products BEGIN INSERT INTO products_fts(products_fts, rowid, search_text) VALUES('delete', old.id, old.search_text); INSERT INTO products_fts(rowid, search_text) VALUES (new.id, new.search_text); END;`);
    if (needsRebuild) db.exec("INSERT INTO products_fts(products_fts) VALUES('rebuild')");
    db.prepare("INSERT INTO catalog_meta(name,value) VALUES('search_dirty',0) ON CONFLICT(name) DO UPDATE SET value=0").run();
  } else {
    // A runtime without FTS cannot maintain its triggers. Rebuild the index if
    // this database is later opened by a runtime that supports trigram search.
    db.exec('DROP TRIGGER IF EXISTS products_ai; DROP TRIGGER IF EXISTS products_ad; DROP TRIGGER IF EXISTS products_au');
    db.prepare("INSERT INTO catalog_meta(name,value) VALUES('search_dirty',1) ON CONFLICT(name) DO UPDATE SET value=1").run();
  }
  const seedProduct = db.prepare('INSERT OR IGNORE INTO products (id,name,shop,price_cents,category,tag,image,search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const p of catalog) seedProduct.run(p.id, p.name, p.shop, Math.round(p.price * 100), p.category, p.tag, p.image, `${p.name} ${p.shop} ${p.category}`.toLowerCase());
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  const productById = db.prepare('SELECT id,name,shop,price_cents,category,tag,image FROM products WHERE id = ?');
  const productJson = row => ({ id:row.id, name:row.name, shop:row.shop, price:row.price_cents/100, category:row.category, tag:row.tag, image:row.image });
  // Existing prototype databases predate account-linked orders.
  if (!db.prepare('PRAGMA table_info(demo_orders)').all().some(column => column.name === 'user_id')) {
    db.exec('ALTER TABLE demo_orders ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS demo_orders_user_created ON demo_orders(user_id, created_at DESC)');
  const attempts = new Map();
  const tokenHash = token => createHash('sha256').update(token).digest('hex');
  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(JSON.stringify(body));
  }
  function cookie(req) {
    const match = /(?:^|;\s*)hh_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
    return match ? match[1] : null;
  }
  function session(req) {
    const token = cookie(req);
    if (!token) return null;
    return db.prepare('SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE token_hash = ? AND expires > ?').get(tokenHash(token), Date.now());
  }
  function setSession(res, userId) {
    const token = randomBytes(32).toString('hex');
    const expires = Date.now() + sessionDuration;
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash(token), userId, expires);
    res.setHeader('Set-Cookie', `hh_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`);
  }
  async function readRaw(req, limit = 4096) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new Error('Body too large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async function readBody(req) { return JSON.parse((await readRaw(req)).toString()); }
  async function confirmPayment(row, sessionId) {
    if (!row || (row.stripe_session_id && row.stripe_session_id !== sessionId)) throw new Error('Unknown payment session.');
    const result = await payments.verifySession({ sessionId, requestId: row.request_id, totalCents: row.total_cents });
    if (result.paid) db.prepare("UPDATE test_payments SET status = 'paid', stripe_session_id = ? WHERE request_id = ?").run(sessionId, row.request_id);
    else if (result.expired) db.prepare("UPDATE test_payments SET status = 'expired' WHERE request_id = ? AND status = 'pending'").run(row.request_id);
    return db.prepare('SELECT status FROM test_payments WHERE request_id = ?').get(row.request_id).status;
  }
  const server = http.createServer(async (req, res) => {
    try {
      const allowedHosts = [`localhost:${req.socket.localPort}`, `127.0.0.1:${req.socket.localPort}`];
      if (!allowedHosts.includes(req.headers.host)) return send(res, 403, { error: 'Invalid host.' });
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && pathname === '/') { res.writeHead(302, { Location: '/shop/' }); return res.end(); }
      if (req.method === 'GET' && assets.has(pathname)) {
        const [filename, type] = assets.get(pathname);
        res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
        return res.end(fs.readFileSync(path.join(__dirname, filename)));
      }
      if (req.method === 'GET' && pathname === '/api/products') {
        const params = new URL(req.url, 'http://localhost').searchParams;
        if (params.has('ids')) {
          const ids = params.get('ids').split(',');
          if (ids.length > 100 || ids.some(id => !/^[1-9][0-9]{0,14}$/.test(id))) return send(res, 400, { error:'Invalid product IDs.' });
          return send(res, 200, { products: [...new Set(ids)].map(id => productById.get(Number(id))).filter(Boolean).map(productJson) });
        }
        const term = (params.get('q') || '').trim().toLowerCase();
        const category = params.get('category') || 'All';
        const afterText = params.get('after') || '0';
        if (term.length > 120 || term.includes('\0') || category.length > 100 || !/^(0|[1-9][0-9]{0,14})$/.test(afterText)) return send(res, 400, { error:'Invalid search.' });
        const after = Number(afterText), indexed = hasSearchIndex && [...term].length >= 3;
        const clauses = [indexed ? 'products_fts.rowid > ?' : 'p.id > ?'], values = [after];
        if (category !== 'All') { clauses.push('p.category = ?'); values.push(category); }
        if (indexed) { clauses.push('products_fts MATCH ?'); values.push(`"${term.replace(/"/g, '""')}"`); }
        if (term) { clauses.push('instr(p.search_text, ?) > 0'); values.push(term); }
        const from = indexed ? 'products p JOIN products_fts ON products_fts.rowid = p.id' : 'products p';
        const rows = db.prepare(`SELECT p.id,p.name,p.shop,p.price_cents,p.category,p.tag,p.image FROM ${from} WHERE ${clauses.join(' AND ')} ORDER BY ${indexed ? 'products_fts.rowid' : 'p.id'} LIMIT 13`).all(...values);
        const hasMore = rows.length > 12;
        const page = rows.slice(0,12).map(productJson);
        return send(res, 200, { products:page, nextCursor:hasMore ? page[page.length-1].id : null });
      }
      if (req.method === 'GET' && pathname === '/api/payment-config') return send(res, 200, { testPayments: !!payments });
      if (req.method === 'POST' && pathname === '/api/stripe-webhook') {
        if (!payments) return send(res, 404, { error: 'Not found.' });
        try {
          const event = payments.verifyWebhook(await readRaw(req, 1024 * 1024), req.headers['stripe-signature']);
          if (event) {
            const row = db.prepare('SELECT * FROM test_payments WHERE request_id = ?').get(event.requestId);
            if (row) await confirmPayment(row, event.sessionId);
          }
          return send(res, 200, { received: true });
        } catch { return send(res, 400, { error: 'Invalid payment event.' }); }
      }
      if (req.method === 'GET' && pathname === '/api/test-payments') {
        if (!payments) return send(res, 404, { error: 'Not found.' });
        const requestId = new URL(req.url, 'http://localhost').searchParams.get('request');
        const row = db.prepare('SELECT * FROM test_payments WHERE request_id = ?').get(requestId);
        if (!row || row.user_id !== (session(req)?.id ?? null)) return send(res, 404, { error: 'Not found.' });
        if (row.status === 'paid' || row.status === 'expired') return send(res, 200, { status: row.status, totalCents: row.total_cents });
        if (!row.stripe_session_id) return send(res, 200, { status: 'pending' });
        try { return send(res, 200, { status: await confirmPayment(row, row.stripe_session_id), totalCents: row.total_cents }); }
        catch { return send(res, 503, { error: 'Unable to check payment status.' }); }
      }
      if (req.method === 'GET' && pathname === '/api/session') return send(res, 200, { user: session(req)?.email || null });
      if (req.method === 'GET' && pathname === '/api/orders') {
        const user = session(req);
        if (!user) return send(res, 401, { error: 'Sign in to see your orders.' });
        const orders = db.prepare("SELECT id, total_cents AS totalCents, created_at AS createdAt, 'demo' AS kind FROM demo_orders WHERE user_id = ? UNION ALL SELECT request_id AS id, total_cents AS totalCents, created_at AS createdAt, 'test payment' AS kind FROM test_payments WHERE user_id = ? AND status = 'paid' ORDER BY createdAt DESC LIMIT 20").all(user.id, user.id);
        return send(res, 200, { orders });
      }
      if (req.method !== 'POST' || !['/api/signup', '/api/signin', '/api/signout', '/api/orders', '/api/test-payments'].includes(pathname)) return send(res, 404, { error: 'Not found.' });
      // Mutation requests must come from this server's origin and use JSON.
      if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send(res, 403, { error: 'Request rejected.' });
      if (pathname === '/api/signout') {
        const token = cookie(req);
        if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
        return send(res, 200, { ok: true }, { 'Set-Cookie': 'hh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
      }
      if (pathname === '/api/orders' || pathname === '/api/test-payments') {
        if (pathname === '/api/test-payments' && !payments) return send(res, 404, { error: 'Not found.' });
        let body;
        try { body = await readBody(req); } catch { return send(res, 400, { error: 'Invalid request.' }); }
        const { requestId, items } = body || {};
        const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
        const address = typeof body?.address === 'string' ? body.address.trim() : '';
        const city = typeof body?.city === 'string' ? body.city.trim() : '';
        if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !address || address.length > 200 || !city || city.length > 100 || !items || typeof items !== 'object' || Array.isArray(items)) return send(res, 400, { error: 'Check your checkout details and try again.' });
        const entries = Object.entries(items);
        if (!entries.length || entries.length > 100 || entries.some(([id, quantity]) => !/^[1-9][0-9]{0,14}$/.test(id) || !productById.get(Number(id)) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99)) return send(res, 400, { error: 'Your cart is invalid. Please update it and try again.' });
        const lines = entries.map(([id, quantity]) => {
          const product = productById.get(Number(id));
          return { id: product.id, name: product.name, quantity, unitCents: product.price_cents };
        }).sort((a, b) => a.id - b.id);
        const fingerprint = createHash('sha256').update(JSON.stringify({ email, address, city, lines })).digest('hex');
        const ownerId = session(req)?.id ?? null;
        if (pathname === '/api/test-payments') {
          const totalCents = lines.reduce((total, line) => total + line.unitCents * line.quantity, 0);
          let row = db.prepare('SELECT * FROM test_payments WHERE request_id = ?').get(requestId);
          if (row && (row.fingerprint !== fingerprint || row.user_id !== ownerId)) return send(res, 409, { error: 'This checkout reference was already used.' });
          if (row?.status === 'paid') return send(res, 409, { error: 'This test payment is already complete.' });
          if (row?.status === 'expired') return send(res, 409, { error: 'This checkout session has expired.' });
          if (row?.checkout_url) return send(res, 200, { url: row.checkout_url });
          if (row && Date.now() - row.created_at > 23 * 60 * 60 * 1000) return send(res, 409, { error: 'This checkout attempt has expired. Start a new attempt.' });
          if (!row) {
            db.prepare("INSERT INTO test_payments (request_id, fingerprint, user_id, total_cents, items, email, address, city, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)").run(requestId, fingerprint, ownerId, totalCents, JSON.stringify(lines), email, address, city, Date.now());
          }
          try {
            const checkout = await payments.createSession({ requestId, email, lines, origin: `http://${req.headers.host}` });
            db.prepare('UPDATE test_payments SET stripe_session_id = ?, checkout_url = ? WHERE request_id = ? AND (stripe_session_id IS NULL OR stripe_session_id = ?)').run(checkout.id, checkout.url, requestId, checkout.id);
            row = db.prepare('SELECT stripe_session_id FROM test_payments WHERE request_id = ?').get(requestId);
            if (row.stripe_session_id !== checkout.id) throw new Error('Payment session mismatch.');
            return send(res, 200, { url: checkout.url });
          } catch { return send(res, 503, { error: 'Unable to start test payment. Retry this attempt.' }); }
        }
        const existing = db.prepare('SELECT fingerprint, total_cents, user_id FROM demo_orders WHERE id = ?').get(requestId);
        if (existing) {
          if (existing.fingerprint !== fingerprint || existing.user_id !== ownerId) return send(res, 409, { error: 'This checkout reference was already used.' });
          return send(res, 200, { id: requestId, totalCents: existing.total_cents });
        }
        const totalCents = lines.reduce((total, line) => total + line.unitCents * line.quantity, 0);
        db.prepare('INSERT INTO demo_orders (id, fingerprint, email, address, city, items, total_cents, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(requestId, fingerprint, email, address, city, JSON.stringify(lines), totalCents, Date.now(), ownerId);
        return send(res, 201, { id: requestId, totalCents });
      }
      const ip = req.socket.remoteAddress;
      const now = Date.now();
      // Bounded, in-memory limit suitable only for the local prototype.
      for (const [key, value] of attempts) if (now - value.start > 60000) attempts.delete(key);
      const rate = attempts.get(ip) || { start: now, count: 0 };
      if (++rate.count > 20) return send(res, 429, { error: 'Too many attempts. Try again shortly.' });
      attempts.set(ip, rate);
      let body;
      try { body = await readBody(req); } catch { return send(res, 400, { error: 'Invalid request.' }); }
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = body?.password;
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 1024) return send(res, 400, { error: 'Enter a valid email and a password of at least 8 characters.' });
      let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (pathname === '/api/signup') {
        if (user) return send(res, 409, { error: 'An account with that email already exists.' });
        const salt = randomBytes(16).toString('hex');
        const hash = (await deriveKey(password, salt, 64)).toString('hex');
        try {
          const result = db.prepare('INSERT INTO users (email, salt, password_hash) VALUES (?, ?, ?)').run(email, salt, hash);
          user = { id: Number(result.lastInsertRowid), email };
        } catch (error) {
          if (error.code === 'ERR_SQLITE_ERROR' && /UNIQUE/.test(error.message)) return send(res, 409, { error: 'An account with that email already exists.' });
          throw error;
        }
      } else {
        // Derive a key even for unknown users to avoid an obvious timing difference.
        const hash = await deriveKey(password, user?.salt || '00000000000000000000000000000000', 64);
        if (!user || !timingSafeEqual(hash, Buffer.from(user.password_hash, 'hex'))) return send(res, 401, { error: 'Email or password is incorrect.' });
      }
      setSession(res, user.id);
      return send(res, 200, { user: user.email });
    } catch (error) {
      console.error('Request failed:', error.message);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
      else res.destroy();
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (require.main === module) {
  const dbPath = process.env.SHOP_DB_PATH || path.join(__dirname, 'shop.sqlite');
  const port = Number(process.env.PORT || 3000);
  const key = process.env.STRIPE_TEST_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_TEST_WEBHOOK_SECRET;
  const payments = key || webhookSecret ? createStripePayments({ secretKey: key, webhookSecret }) : null;
  createShopServer(dbPath, { payments }).listen(port, '127.0.0.1', () => console.log(`Shop running at http://localhost:${port}/shop/`));
}
module.exports = { createShopServer };
