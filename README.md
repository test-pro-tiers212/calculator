# Calculator

A dependency-free calculator for Node.js 22 or newer. No installation step is needed.

## Command line

Quote expressions so the shell preserves operators and parentheses:

```sh
node calculator.js "2 + 3 * (4 - 1)"  # 11
node calculator.js "2 ^ 3 ^ 2"        # 512
npm start -- "25 / 4"                # 6.25
node calculator.js --help
```

Supports decimal and scientific notation, parentheses, unary `+`/`-`, and operators `+`, `-`, `*`, `/`, `%`, `^`. Multiplication, division and remainder precede addition and subtraction. Powers associate to the right and precede unary signs: `-2 ^ 2` is `-4`, and `2 ^ -2` is `0.25`. `%` is JavaScript's remainder operator (the result has the dividend's sign), not a percentage operator. Implicit multiplication and function calls in expressions are not supported.

Errors go to stderr with exit status 1. Expressions are limited to 4096 characters and 128 recursive parsing levels. Input is parsed as arithmetic and never passed to `eval`.

## JavaScript API

```js
const calculator = require('./calculator');

calculator.add(2, 3);               // 5
calculator.subtract(7, 2);          // 5
calculator.multiply(4, 3);          // 12
calculator.divide(9, 2);            // 4.5
calculator.modulo(10, 3);           // 1
calculator.power(2, 3);             // 8
calculator.sqrt(81);                // 9
calculator.percentage(200, 15);     // 30 (15% of 200)
calculator.evaluate('2 * (3 + 4)'); // 14
```

API operands must be finite numbers; numeric strings are rejected. Division or remainder by zero, negative square roots, and non-finite results throw errors. Calculations use JavaScript floating-point numbers, so `0.1 + 0.2` yields `0.30000000000000004`; this is not a decimal financial calculator.

## Tests

```sh
npm test
```

## Shopping prototype

Run `npm install` and then `npm run shop` with Node.js 22.13 or newer and open `http://localhost:3000/shop/`. The shop server listens only on loopback. It stores prototype accounts and sessions in `shop/shop.sqlite` (override with `SHOP_DB_PATH`) and uses Node's experimental SQLite module. Use test credentials only. This single-process local server is not ready for production or shared deployment; it needs a production identity service, HTTPS, durable managed storage and distributed rate limiting before exposure to users.

The sample catalog is seeded into local SQLite. Search and categories are served in pages; SQLite builds with FTS5 trigram support index searches of three or more characters; shorter searches and builds without FTS5 scan the catalog. Node 22.13’s bundled SQLite uses the scan fallback. Cart contents are stored in the browser. SQLite and the single local process are prototype choices, so production scaling still needs managed storage and infrastructure. Checkout records demo orders in the same local database, with server-validated catalog prices and retry protection. Signed-in users can see their 20 most recent demo orders; guest orders and orders placed before account history was added are not linked to an account. No payment is collected and no order is shipped. Order records include the supplied test email and address; delete the local SQLite database to remove them. Product images and fonts require an internet connection.


### Optional Stripe test checkout

For local test payments, set `STRIPE_TEST_SECRET_KEY` to a Stripe test-mode secret or restricted key and `STRIPE_TEST_WEBHOOK_SECRET` to the signing secret from Stripe CLI forwarding to `http://localhost:3000/api/stripe-webhook`, then run `npm run shop`. Both values are required; live keys and live events are rejected. The checkout page offers a test-card option when configured. Stripe redirects back to the local shop, which checks the session with Stripe before recording the payment as complete. Webhook delivery also updates payment status. Test payments use server catalog prices and do not ship products. Keep keys outside the repository. The local prototype is not suitable for real payments or production deployment.
