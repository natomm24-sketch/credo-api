const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const querystring = require('node:querystring');
const {
  createKirleCredoClient,
  safeCredoRedirect,
  secretFromEnv,
  shopIdFor,
} = require('./kirle-credo');

const env = {
  CREDO_KIRLE_CLIENT_CREDENTIALS: 'secret:with-colon',
  CREDO_KIRLE_INSTALLMENT_SHOP_ID: '136570',
  CREDO_KIRLE_DAKAVI_SHOP_ID: '136571',
  KIRLE_STOREFRONT_URL: 'https://kirle.ge',
};

test('keeps Kirle installment and Da-Ka-Vi shop IDs isolated', () => {
  assert.equal(shopIdFor('installment', env), 136570);
  assert.equal(shopIdFor('dakavi', env), 136571);
});

test('uses the entire bank secret, including a colon', () => {
  assert.equal(secretFromEnv(env), 'secret:with-colon');
});

test('accepts only HTTPS redirects owned by Credo', () => {
  assert.equal(safeCredoRedirect('https://ganvadeba.credo.ge/application/1'), 'https://ganvadeba.credo.ge/application/1');
  assert.throws(() => safeCredoRedirect('https://credo.ge.evil.example/application/1'), /unsafe redirect/);
  assert.throws(() => safeCredoRedirect('http://ganvadeba.credo.ge/application/1'), /unsafe redirect/);
});

test('uses the same signed Credo widget redirect flow as Ezzy and Comfortmix', async () => {
  let widgetRequest;
  const http = {
    get: async () => ({
      data: { title: 'CLIO RING', variants: [{ id: 7, title: 'Default Title', price: 49000, available: true }] },
    }),
    post: async (url, body, options) => {
      widgetRequest = { url, body: querystring.parse(body), options };
      return { headers: { location: 'https://ganvadeba.credo.ge/application/1' }, data: {} };
    },
  };
  const client = createKirleCredoClient({ http, env });
  const result = await client.start({
    method: 'dakavi',
    items: [{ handle: 'clio-ring', variantId: '7', quantity: 1 }],
    deliveryZone: 'tbilisi',
  });

  assert.equal(widgetRequest.url, 'https://ganvadeba.credo.ge/widget_api/index.php');
  assert.equal(widgetRequest.body.merchantId, '136571');
  assert.equal(widgetRequest.body.installmentLength, '8');
  assert.equal(widgetRequest.body['products[0][price]'], '49800');
  assert.equal('personalNumber' in widgetRequest.body, false);
  const hashSource = `7CLIO RING1498000${env.CREDO_KIRLE_CLIENT_CREDENTIALS}`;
  assert.equal(widgetRequest.body.check, crypto.createHash('md5').update(hashSource).digest('hex'));
  assert.equal(widgetRequest.options.maxRedirects, 0);
  assert.equal(result.redirectUrl, 'https://ganvadeba.credo.ge/application/1');
});

test('uses the standard shop ID and four-month selection for installment', async () => {
  let widgetBody;
  const http = {
    get: async () => ({ data: { title: 'Ring', variants: [{ id: 9, title: 'Default Title', price: 10000, available: true }] } }),
    post: async (_url, body) => {
      widgetBody = querystring.parse(body);
      return { headers: {}, data: { URL: 'https://ganvadeba.credo.ge/application/2' } };
    },
  };
  const client = createKirleCredoClient({ http, env });
  await client.start({ method: 'installment', items: [{ handle: 'ring', variantId: '9', quantity: 1 }], deliveryZone: 'region' });
  assert.equal(widgetBody.merchantId, '136570');
  assert.equal(widgetBody.installmentLength, '4');
  assert.equal(widgetBody['products[0][price]'], '11100');
});

