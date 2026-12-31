const test = require('node:test');
const assert = require('node:assert/strict');
const Stripe = require('stripe');
const { createStripePayments } = require('./stripe-payments');
const requestId = 'd75a1b1c-0123-4def-8abc-1234567890ab';
const sessionId = 'cs_test_example';
const webhookSecret = 'whsec_example';
const checkout = { requestId, email:'test@example.com', origin:'http://localhost:3000', lines:[{name:'Mug',unitCents:3200,quantity:2}] };
function fixture() {
  const calls = [];
  const returned = { id:sessionId, url:'https://checkout.stripe.com/c/pay/example', livemode:false, mode:'payment', metadata:{requestId}, currency:'usd', amount_total:6400, payment_status:'unpaid' };
  const realStripe = new Stripe('sk_test_example');
  const client = { checkout:{sessions:{ create:async (...args)=>{calls.push(args); return returned;}, retrieve:async ()=>returned }}, webhooks:realStripe.webhooks };
  return { api:createStripePayments({secretKey:'sk_test_example',webhookSecret,client}), calls, returned, realStripe };
}

test('only test mode can construct a payment adapter', () => {
  assert.throws(()=>createStripePayments({secretKey:'sk_live_example',webhookSecret}), /test-mode/);
  assert.throws(()=>createStripePayments({secretKey:'sk_test_example'}), /webhook/);
});

test('checkout sends server prices, a stable idempotency key and local return URLs', async () => {
  const {api,calls,returned}=fixture();
  assert.deepEqual(await api.createSession(checkout), {id:sessionId,url:returned.url});
  assert.equal(calls[0][0].line_items[0].price_data.unit_amount, 3200);
  assert.equal(calls[0][0].line_items[0].quantity, 2);
  assert.equal(calls[0][0].metadata.requestId, requestId);
  assert.equal(calls[0][1].idempotencyKey, `shop-test-${requestId}`);
  assert.match(calls[0][0].success_url, /^http:\/\/localhost:3000\/shop\//);
  await assert.rejects(api.createSession({...checkout,origin:'http://evil.example:3000'}));
  returned.livemode=true;
  await assert.rejects(api.createSession(checkout), /Invalid checkout session/);
});

test('only a matching paid test session can be marked paid', async () => {
  const {api,returned}=fixture();
  const query={sessionId,requestId,totalCents:6400};
  assert.deepEqual(await api.verifySession(query),{paid:false,expired:false});
  returned.status='expired';
  assert.deepEqual(await api.verifySession(query),{paid:false,expired:true});
  returned.payment_status='paid';
  assert.deepEqual(await api.verifySession(query),{paid:true,expired:false});
  returned.amount_total=1;
  await assert.rejects(api.verifySession(query), /does not match/);
  returned.amount_total=6400; returned.livemode=true;
  await assert.rejects(api.verifySession(query), /does not match/);
});

test('webhooks require a valid Stripe signature and reject live events', () => {
  const {api,realStripe}=fixture();
  const event={livemode:false,type:'checkout.session.completed',data:{object:{id:sessionId,metadata:{requestId}}}};
  const body=JSON.stringify(event);
  const signature=realStripe.webhooks.generateTestHeaderString({payload:body,secret:webhookSecret});
  assert.deepEqual(api.verifyWebhook(body,signature),{sessionId,requestId});
  assert.throws(()=>api.verifyWebhook(body,'invalid'));
  const live=JSON.stringify({...event,livemode:true});
  const liveSignature=realStripe.webhooks.generateTestHeaderString({payload:live,secret:webhookSecret});
  assert.throws(()=>api.verifyWebhook(live,liveSignature),/Live events/);
});
