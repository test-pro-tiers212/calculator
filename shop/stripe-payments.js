// Test-mode Stripe adapter. The caller owns persistence and must only mark an
// order paid after verifySession reports a paid session for that order.
const Stripe = require('stripe');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createStripePayments({ secretKey, webhookSecret, client } = {}) {
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(secretKey || '')) throw new Error('A Stripe test-mode secret key is required.');
  if (typeof webhookSecret !== 'string' || !webhookSecret.startsWith('whsec_')) throw new Error('A Stripe webhook signing secret is required.');
  const stripe = client || new Stripe(secretKey);

  async function createSession({ requestId, email, lines, origin }) {
    if (!uuid.test(requestId) || typeof email !== 'string' || !email || !Array.isArray(lines) || !lines.length || lines.length > 100) throw new Error('Invalid checkout details.');
    let parsed;
    try { parsed = new URL(origin); } catch { throw new Error('Invalid local origin.'); }
    if (parsed.origin !== origin || parsed.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.port) throw new Error('Invalid local origin.');
    if (lines.some(line => !line || typeof line.name !== 'string' || !line.name || !Number.isSafeInteger(line.unitCents) || line.unitCents < 1 || !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 99)) throw new Error('Invalid checkout items.');
    const session = await stripe.checkout.sessions.create({
      mode: 'payment', payment_method_types: ['card'], customer_email: email,
      line_items: lines.map(line => ({ price_data: { currency: 'usd', unit_amount: line.unitCents, product_data: { name: line.name } }, quantity: line.quantity })),
      metadata: { requestId },
      success_url: `${origin}/shop/?payment=success&request=${requestId}`,
      cancel_url: `${origin}/shop/?payment=cancel&request=${requestId}`
    }, { idempotencyKey: `shop-test-${requestId}` });
    let checkoutUrl;
    try { checkoutUrl = new URL(session.url); } catch { throw new Error('Invalid checkout session.'); }
    if (session.livemode !== false || session.mode !== 'payment' || !/^cs_test_[A-Za-z0-9_]+$/.test(session.id || '') || checkoutUrl.protocol !== 'https:' || checkoutUrl.hostname !== 'checkout.stripe.com' || checkoutUrl.port || checkoutUrl.username || checkoutUrl.password) throw new Error('Invalid checkout session.');
    return { id: session.id, url: checkoutUrl.href };
  }

  async function verifySession({ sessionId, requestId, totalCents }) {
    if (!/^cs_test_[A-Za-z0-9_]+$/.test(sessionId || '') || !uuid.test(requestId) || !Number.isSafeInteger(totalCents) || totalCents < 1) throw new Error('Invalid payment reference.');
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.id !== sessionId || session.livemode !== false || session.mode !== 'payment' || session.metadata?.requestId !== requestId || session.currency !== 'usd' || session.amount_total !== totalCents) throw new Error('Payment session does not match the order.');
    const paid = session.payment_status === 'paid';
    return { paid, expired: !paid && session.payment_status === 'unpaid' && session.status === 'expired' };
  }

  function verifyWebhook(rawBody, signature) {
    const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    if (event.livemode !== false) throw new Error('Live events are not accepted.');
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return null;
    const session = event.data?.object;
    if (!/^cs_test_[A-Za-z0-9_]+$/.test(session?.id || '') || !uuid.test(session?.metadata?.requestId || '')) throw new Error('Invalid event session.');
    return { sessionId: session.id, requestId: session.metadata.requestId };
  }

  return { createSession, verifySession, verifyWebhook };
}

module.exports = { createStripePayments };
