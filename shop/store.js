(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShopStore = factory();
})(typeof globalThis === 'object' ? globalThis : this, function () {
  function filterProducts(products, category, query) {
    const term = query.trim().toLowerCase();
    return products.filter(product => (category === 'All' || product.category === category) &&
      `${product.name} ${product.shop} ${product.category}`.toLowerCase().includes(term));
  }

  function readCartRaw(raw) {
    let parsed;
    try { parsed = JSON.parse(raw || '{}'); } catch { return {}; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cart = {};
    for (const [id, quantity] of Object.entries(parsed)) {
      if (/^[1-9][0-9]{0,14}$/.test(id) && Number.isSafeInteger(quantity) && quantity > 0) cart[id] = quantity;
    }
    return cart;
  }

  function readCart(raw, products) {
    const parsed = readCartRaw(raw), cart = {};
    for (const product of products) if (parsed[product.id]) cart[product.id] = parsed[product.id];
    return cart;
  }

  function cartTotal(cart, products) {
    return products.reduce((sum, product) => sum + product.price * (cart[product.id] || 0), 0);
  }

  function subtractPurchased(cart, purchased) {
    const remaining = { ...cart };
    for (const [id, quantity] of Object.entries(purchased)) {
      const left = (remaining[id] || 0) - quantity;
      if (left > 0) remaining[id] = left;
      else delete remaining[id];
    }
    return remaining;
  }

  function readPending(raw) {
    try {
      const pending = JSON.parse(raw);
      const details = JSON.parse(pending.fingerprint);
      if (typeof pending.id !== 'string' || !details || typeof details.email !== 'string' || typeof details.address !== 'string' || typeof details.city !== 'string' || !details.items || typeof details.items !== 'object' || Array.isArray(details.items)) return null;
      return { id: pending.id, fingerprint: pending.fingerprint, kind: pending.kind === 'payment' ? 'payment' : 'demo', details };
    } catch { return null; }
  }

  return { filterProducts, readCart, readCartRaw, cartTotal, subtractPurchased, readPending };
});
