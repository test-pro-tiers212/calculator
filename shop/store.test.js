const test = require('node:test');
const assert = require('node:assert/strict');
const { filterProducts, readCart, cartTotal } = require('./store');
const products = [
  { id: 1, name: 'Ceramic Mug', shop: 'Clay Studio', category: 'Home', price: 32 },
  { id: 2, name: 'Gold Ring', shop: 'Marlow', category: 'Jewelry', price: 48 }
];

test('search matches names, makers and categories with category filtering', () => {
  assert.deepEqual(filterProducts(products, 'All', ' CLAY '), [products[0]]);
  assert.deepEqual(filterProducts(products, 'Jewelry', 'ring'), [products[1]]);
  assert.deepEqual(filterProducts(products, 'Home', 'ring'), []);
  assert.deepEqual(filterProducts(products, 'All', ''), products);
});

test('cart restores valid product quantities and discards corrupt or stale data', () => {
  assert.deepEqual(readCart('{bad', products), {});
  assert.deepEqual(readCart('null', products), {});
  assert.deepEqual(readCart('{"1":2,"2":-1,"99":4}', products), {1: 2});
  assert.deepEqual(readCart('{"1":"2","2":1.5}', products), {});
});

test('cart totals quantities for known products', () => {
  assert.equal(cartTotal({1: 2, 2: 1}, products), 112);
  assert.equal(cartTotal({}, products), 0);
});

test('checkout recovery preserves other cart items and reads only valid pending attempts', () => {
  const { subtractPurchased, readPending } = require('./store');
  assert.deepEqual(subtractPurchased({1: 3, 2: 1}, {1: 2}), {1: 1, 2: 1});
  assert.deepEqual(subtractPurchased({2: 1}, {1: 2}), {2: 1});
  const details = {email:'test@example.com', address:'Test Street', city:'Testville', items:{1:1}};
  assert.deepEqual(readPending(JSON.stringify({id:'id',fingerprint:JSON.stringify(details)})), {id:'id',fingerprint:JSON.stringify(details),kind:'demo',details});
  assert.equal(readPending('invalid'), null);
  assert.equal(readPending(JSON.stringify({id:'id',fingerprint:'{}'})), null);
});
