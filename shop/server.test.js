const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createShopServer } = require('./server');

function listen(server) { return new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); }
function close(server) { return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }

test('accounts persist, enforce credentials, and revoke sessions', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-test-'));
  const db = path.join(dir, 'test.sqlite');
  let server = createShopServer(db);
  await listen(server);
  t.after(async () => { if (server.listening) await close(server); fs.rmSync(dir, {recursive:true, force:true}); });
  let origin = `http://127.0.0.1:${server.address().port}`;
  async function request(endpoint, body, cookie, originHeader = origin) {
    const response = await fetch(origin + endpoint, body === undefined ? {headers: cookie ? {cookie} : {}} : {
      method:'POST', headers:{'content-type':'application/json', origin:originHeader, ...(cookie ? {cookie} : {})}, body:JSON.stringify(body)
    });
    return { status:response.status, body:await response.json(), cookie:response.headers.get('set-cookie')?.split(';')[0] };
  }
  const forbiddenHost = await new Promise((resolve, reject) => {
    http.get(origin + '/api/session', {headers:{host:'evil.example'}}, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(forbiddenHost, 403);
  const credentials = {email:'Test@Example.com', password:'example-password'};
  assert.equal((await request('/api/signup', credentials, null, 'http://evil.example')).status, 403);
  assert.equal((await request('/api/signup', {...credentials,password:'short'})).status, 400);
  const signup = await request('/api/signup', credentials);
  assert.equal(signup.status, 200);
  assert.equal(signup.body.user, 'test@example.com');
  assert.ok(signup.cookie);
  assert.equal((await request('/api/session', undefined, signup.cookie)).body.user, 'test@example.com');
  assert.equal((await request('/api/signup', credentials)).status, 409);
  assert.equal((await request('/api/signin', {...credentials,password:'wrong-password'})).status, 401);
  assert.equal((await request('/api/signin', {...credentials,email:'missing@example.com'})).status, 401);
  assert.equal((await request('/api/signout', {}, signup.cookie)).status, 200);
  assert.equal((await request('/api/session', undefined, signup.cookie)).body.user, null);
  await close(server);
  server = createShopServer(db);
  await listen(server);
  origin = `http://127.0.0.1:${server.address().port}`;
  const signin = await request('/api/signin', credentials);
  assert.equal(signin.status, 200);
  assert.equal((await request('/api/session', undefined, signin.cookie)).body.user, 'test@example.com');
});

test('demo checkout validates the cart, persists server prices and handles retries', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-order-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  let server = createShopServer(dbPath);
  await listen(server);
  t.after(async () => { if (server.listening) await close(server); fs.rmSync(dir, {recursive:true, force:true}); });
  let origin = `http://127.0.0.1:${server.address().port}`;
  const post = async body => {
    const response = await fetch(origin + '/api/orders', {method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
    return {status:response.status, body:await response.json()};
  };
  const order = {requestId:'d75a1b1c-0123-4def-8abc-1234567890ab',email:'buyer@example.com',address:'123 Test St',city:'Testville',items:{1:2,4:1},totalCents:1};
  assert.equal((await post({...order,items:{}})).status, 400);
  assert.equal((await post({...order,items:{999:1}})).status, 400);
  assert.equal((await post({...order,items:{1:-1}})).status, 400);
  assert.equal((await post({...order,address:'   '})).status, 400);
  const created = await post(order);
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, {id:order.requestId,totalCents:11200});
  assert.deepEqual((await post(order)), {status:200,body:created.body});
  assert.equal((await post({...order,city:'Other City'})).status, 409);
  await close(server);
  server = createShopServer(dbPath);
  await listen(server);
  origin = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await post(order), {status:200,body:created.body});
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath, {readOnly:true});
  const saved = db.prepare('SELECT * FROM demo_orders').all();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].total_cents, 11200);
  assert.equal(JSON.parse(saved[0].items)[0].unitCents, 3200);
  db.close();
});

test('order history is private to the signed-in account and migrates existing databases', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-history-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const oldDb = new DatabaseSync(dbPath);
  oldDb.exec(`CREATE TABLE demo_orders (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL, city TEXT NOT NULL, items TEXT NOT NULL, total_cents INTEGER NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO demo_orders VALUES ('legacy', 'old', 'guest@example.com', 'address', 'city', '[]', 100, 1);`);
  oldDb.close();
  const server = createShopServer(dbPath);
  await listen(server);
  t.after(async () => { await close(server); fs.rmSync(dir, {recursive:true, force:true}); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(endpoint, body, cookie) {
    const response = await fetch(origin + endpoint, body === undefined ? {headers: cookie ? {cookie} : {}} : {method:'POST',headers:{'content-type':'application/json',origin,...(cookie ? {cookie} : {})},body:JSON.stringify(body)});
    return { status:response.status, body:await response.json(), cookie:response.headers.get('set-cookie')?.split(';')[0] };
  }
  assert.equal((await call('/api/orders')).status, 401);
  const alice = await call('/api/signup',{email:'alice@example.com',password:'test-password'});
  const bob = await call('/api/signup',{email:'bob@example.com',password:'test-password'});
  const order = {requestId:'d75a1b1c-0123-4def-8abc-1234567890ab',email:'alice@example.com',address:'123 Test St',city:'Testville',items:{1:1}};
  assert.equal((await call('/api/orders', order, alice.cookie)).status, 201);
  assert.equal((await call('/api/orders', order, alice.cookie)).status, 200);
  assert.equal((await call('/api/orders', order, bob.cookie)).status, 409);
  assert.equal((await call('/api/orders', {...order,requestId:'d75a1b1c-0123-4def-8abc-1234567890ac'})).status, 201);
  const aliceHistory = await call('/api/orders', undefined, alice.cookie);
  assert.equal(aliceHistory.body.orders.length, 1);
  assert.equal(aliceHistory.body.orders[0].id, order.requestId);
  assert.equal(aliceHistory.body.orders[0].totalCents, 3200);
  assert.deepEqual((await call('/api/orders', undefined, bob.cookie)).body.orders, []);
  const db = new DatabaseSync(dbPath, {readOnly:true});
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM demo_orders WHERE id = 'legacy'").get().count, 1);
  db.close();
});

test('test checkout stores server-priced pending payments and confirms only verified provider state', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-payment-test-'));
  const dbPath = path.join(dir, 'test.sqlite');
  let paid = false, calls = 0;
  const requestId = 'd75a1b1c-0123-4def-8abc-1234567890ab';
  const payments = {
    async createSession(input) { calls++; assert.equal(input.lines[0].unitCents, 3200); return {id:'cs_test_fixture',url:'https://checkout.stripe.com/c/pay/fixture'}; },
    async verifySession(input) { assert.deepEqual(input,{sessionId:'cs_test_fixture',requestId,totalCents:6400}); return {paid}; },
    verifyWebhook(raw, signature) { if (signature !== 'valid') throw new Error('bad signature'); return JSON.parse(raw.toString()); }
  };
  let server = createShopServer(dbPath, {payments});
  await listen(server);
  t.after(async () => { if(server.listening) await close(server); fs.rmSync(dir, {recursive:true, force:true}); });
  let origin = `http://127.0.0.1:${server.address().port}`;
  async function call(endpoint, body, extra={}) {
    const response=await fetch(origin+endpoint,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json',origin,...extra},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  }
  assert.deepEqual((await call('/api/payment-config')).body,{testPayments:true});
  const order={requestId,email:'test@example.com',address:'123 Test St',city:'Testville',items:{1:2},totalCents:1};
  assert.equal((await call('/api/test-payments',{...order,items:{999:1}})).status,400);
  assert.equal((await call('/api/test-payments',order)).body.url,'https://checkout.stripe.com/c/pay/fixture');
  assert.equal((await call('/api/test-payments',order)).status,200);
  assert.equal(calls,1);
  assert.equal((await call('/api/test-payments',{...order,city:'Other'})).status,409);
  assert.equal((await call(`/api/test-payments?request=${requestId}`)).body.status,'pending');
  assert.equal((await call('/api/stripe-webhook',{requestId,sessionId:'cs_test_fixture'},{'stripe-signature':'bad'})).status,400);
  paid=true;
  assert.equal((await call('/api/stripe-webhook',{requestId,sessionId:'cs_test_fixture'},{'stripe-signature':'valid'})).status,200);
  assert.deepEqual((await call(`/api/test-payments?request=${requestId}`)).body,{status:'paid',totalCents:6400});
  await close(server);
  server=createShopServer(dbPath,{payments}); await listen(server); origin=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await call(`/api/test-payments?request=${requestId}`)).body.status,'paid');
});

test('server talks to the Stripe SDK through a local synthetic HTTP provider', async t => {
  const Stripe = require('stripe');
  const { createStripePayments } = require('./stripe-payments');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-stripe-http-test-'));
  const requestId='d75a1b1c-0123-4def-8abc-1234567890ab';
  const sessionId='cs_test_fixture';
  const webhookSecret='whsec_fixture';
  let form, key, paymentStatus='unpaid';
  const provider=http.createServer(async (req,res)=>{
    if (req.method==='POST' && req.url==='/v1/checkout/sessions') {
      const chunks=[]; for await (const chunk of req) chunks.push(chunk);
      form=new URLSearchParams(Buffer.concat(chunks).toString()); key=req.headers['idempotency-key'];
    } else if (req.method!=='GET' || req.url!==`/v1/checkout/sessions/${sessionId}`) {
      res.writeHead(404,{'content-type':'application/json'}); return res.end('{}');
    }
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:sessionId,object:'checkout.session',url:'https://checkout.stripe.com/c/pay/fixture',livemode:false,mode:'payment',metadata:{requestId},currency:'usd',amount_total:6400,payment_status:paymentStatus}));
  });
  await listen(provider);
  const client=new Stripe('sk_test_fixture',{host:'127.0.0.1',port:provider.address().port,protocol:'http',maxNetworkRetries:0});
  const payments=createStripePayments({secretKey:'sk_test_fixture',webhookSecret,client});
  const server=createShopServer(path.join(dir,'shop.sqlite'),{payments});
  await listen(server);
  t.after(async()=>{await close(server); await close(provider); fs.rmSync(dir,{recursive:true,force:true});});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const order={requestId,email:'fixture@example.com',address:'123 Test Street',city:'Testville',items:{1:2},totalCents:1};
  const response=await fetch(origin+'/api/test-payments',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(order)});
  assert.equal(response.status,200);
  assert.equal((await response.json()).url,'https://checkout.stripe.com/c/pay/fixture');
  assert.equal(form.get('line_items[0][price_data][unit_amount]'),'3200');
  assert.equal(form.get('line_items[0][quantity]'),'2');
  assert.equal(form.get('metadata[requestId]'),requestId);
  assert.equal(key,`shop-test-${requestId}`);
  assert.equal((await (await fetch(`${origin}/api/test-payments?request=${requestId}`)).json()).status,'pending');
  paymentStatus='paid';
  const payload=JSON.stringify({livemode:false,type:'checkout.session.completed',data:{object:{id:sessionId,metadata:{requestId}}}});
  const signature=client.webhooks.generateTestHeaderString({payload,secret:webhookSecret});
  const webhook=await fetch(origin+'/api/stripe-webhook',{method:'POST',headers:{'content-type':'application/json','stripe-signature':signature},body:payload});
  assert.equal(webhook.status,200);
  assert.equal((await (await fetch(`${origin}/api/test-payments?request=${requestId}`)).json()).status,'paid');
});

test('catalog search preserves substring matching and pages through indexed products', async t => {
  const { DatabaseSync }=require('node:sqlite');
  const catalog=require('./catalog');
  const {filterProducts}=require('./store');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-catalog-test-'));
  const dbPath=path.join(dir,'shop.sqlite');
  let server=createShopServer(dbPath); await listen(server);
  t.after(async()=>{if(server.listening)await close(server);fs.rmSync(dir,{recursive:true,force:true});});
  let origin=`http://127.0.0.1:${server.address().port}`;
  async function get(params={}) { const response=await fetch(`${origin}/api/products?${new URLSearchParams(params)}`);return {status:response.status,body:await response.json()}; }
  for(const query of ['mug','UG','clay & kin','ring','art & prints','a','not found','"',' & ',' & k','o.','io ','sunday paper co.','gold stacking','ery',' & kin studio','"""']) {
    const result=await get({q:query});
    assert.equal(result.status,200,query);
    assert.deepEqual(result.body.products.map(p=>p.id),filterProducts(catalog,'All',query).map(p=>p.id),query);
  }
  const byCategory=await get({q:'gold',category:'Jewelry'});
  assert.deepEqual(byCategory.body.products.map(p=>p.id),[4]);
  assert.equal((await get({after:'bad'})).status,400);
  assert.equal((await get({ids:'1,bad'})).status,400);
  assert.deepEqual((await get({ids:'4,1,4,999'})).body.products.map(p=>p.id),[4,1]);
  const writer=new DatabaseSync(dbPath);
  const insert=writer.prepare('INSERT INTO products (id,name,shop,price_cents,category,tag,image,search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for(let id=100;id<115;id++) insert.run(id,`Special Mug ${id}`,'Maker',1234,'Home & Living','NEW','photo-fixture',`special mug ${id} maker home & living`);
  writer.close();
  const first=await get({q:'mug'}); const second=await get({q:'mug',after:String(first.body.nextCursor)});
  assert.equal(first.body.products.length,12);
  assert.equal(second.body.products.length,4);
  assert.equal(second.body.nextCursor,null);
  assert.equal(new Set([...first.body.products,...second.body.products].map(p=>p.id)).size,16);
  const order={requestId:'c75a1b1c-0123-4def-8abc-1234567890ab',email:'test@example.com',address:'123 Test Street',city:'Testville',items:{100:2},totalCents:1};
  const response=await fetch(origin+'/api/orders',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(order)});
  assert.equal(response.status,201);
  assert.equal((await response.json()).totalCents,2468);
  await close(server); server=createShopServer(dbPath);await listen(server);origin=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await get({q:'special mug 114'})).body.products[0].id,114);
});

test('expired test sessions are recorded and cannot be reused', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-expired-test-'));
  const dbPath=path.join(dir,'shop.sqlite');
  const requestId='d75a1b1c-0123-4def-8abc-1234567890ab';
  let state='pending', checks=0;
  const payments={
    async createSession(){return {id:'cs_test_fixture',url:'https://checkout.stripe.com/c/pay/fixture'};},
    async verifySession(){checks++;return {paid:state==='paid',expired:state==='expired'};},
    verifyWebhook(){return {sessionId:'cs_test_fixture',requestId};}
  };
  let server=createShopServer(dbPath,{payments});await listen(server);
  t.after(async()=>{if(server.listening)await close(server);fs.rmSync(dir,{recursive:true,force:true});});
  let origin=`http://127.0.0.1:${server.address().port}`;
  async function post(body){return fetch(origin+'/api/test-payments',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});}
  async function status(){return (await fetch(`${origin}/api/test-payments?request=${requestId}`)).json();}
  const order={requestId,email:'test@example.com',address:'123 Test Street',city:'Testville',items:{1:1}};
  assert.equal((await post(order)).status,200);
  assert.equal((await status()).status,'pending');
  state='expired';
  assert.equal((await status()).status,'expired');
  assert.equal((await post(order)).status,409);
  const checksBefore=checks;
  await close(server);server=createShopServer(dbPath,{payments});await listen(server);origin=`http://127.0.0.1:${server.address().port}`;
  assert.equal((await status()).status,'expired');
  assert.equal(checks,checksBefore);
});

test('a stale expiry response cannot replace a confirmed payment', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-payment-race-'));
  const requestId='d75a1b1c-0123-4def-8abc-1234567890ab';
  const waiting=[]; let bothReady;
  const ready=new Promise(resolve=>{bothReady=resolve;});
  const payments={
    async createSession(){return {id:'cs_test_fixture',url:'https://checkout.stripe.com/c/pay/fixture'};},
    verifySession(){return new Promise(resolve=>{waiting.push(resolve);if(waiting.length===2)bothReady();});},
    verifyWebhook(){return null;}
  };
  const server=createShopServer(path.join(dir,'shop.sqlite'),{payments});await listen(server);
  t.after(async()=>{await close(server);fs.rmSync(dir,{recursive:true,force:true});});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const order={requestId,email:'test@example.com',address:'123 Test Street',city:'Testville',items:{1:1}};
  assert.equal((await fetch(origin+'/api/test-payments',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(order)})).status,200);
  const one=fetch(`${origin}/api/test-payments?request=${requestId}`).then(r=>r.json());
  const two=fetch(`${origin}/api/test-payments?request=${requestId}`).then(r=>r.json());
  await ready;
  waiting[0]({paid:true,expired:false}); assert.equal((await one).status,'paid');
  waiting[1]({paid:false,expired:true}); assert.equal((await two).status,'paid');
});

test('catalog remains searchable when switching between indexed and scan modes', async t => {
  const {DatabaseSync}=require('node:sqlite');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shop-search-mode-'));
  const dbPath=path.join(dir,'shop.sqlite');
  let server=createShopServer(dbPath);await listen(server);
  t.after(async()=>{if(server.listening)await close(server);fs.rmSync(dir,{recursive:true,force:true});});
  await close(server);
  server=createShopServer(dbPath,{searchIndexEnabled:false});await listen(server);
  const writer=new DatabaseSync(dbPath);
  writer.prepare('INSERT INTO products (id,name,shop,price_cents,category,tag,image,search_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(100,'Unusual Teapot','Fixture Maker',2500,'Home & Living','NEW','photo-fixture','unusual teapot fixture maker home & living');
  writer.prepare('UPDATE products SET name=?, search_text=? WHERE id=?').run('Revised Mug','revised mug clay & kin studio home & living',1);
  writer.close();
  let origin=`http://127.0.0.1:${server.address().port}`;
  const search=async query=>(await (await fetch(`${origin}/api/products?q=${encodeURIComponent(query)}`)).json()).products.map(p=>p.id);
  assert.deepEqual(await search('unusual teapot'),[100]);
  assert.deepEqual(await search('revised mug'),[1]);
  await close(server);server=createShopServer(dbPath);await listen(server);origin=`http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await search('unusual teapot'),[100]);
  assert.deepEqual(await search('revised mug'),[1]);
  assert.deepEqual(await search('everyday ceramic mug'),[]);
});
