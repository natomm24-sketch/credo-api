const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createKirleCredoClient,
  credentialsFromEnv,
  safeCredoRedirect,
  shopIdFor,
} = require('./kirle-credo');

const env = {
  CREDO_KIRLE_CLIENT_CREDENTIALS: 'client:secret',
  CREDO_KIRLE_INSTALLMENT_SHOP_ID: '136570',
  CREDO_KIRLE_DAKAVI_SHOP_ID: '136571',
  CREDO_KIRLE_API_BASE: 'https://openapigateway.credo.ge',
  KIRLE_STOREFRONT_URL: 'https://kirle.ge',
};

test('keeps Kirle installment and Da-Ka-Vi shop IDs isolated', () => {
  assert.equal(shopIdFor('installment', env), 136570);
  assert.equal(shopIdFor('dakavi', env), 136571);
});

test('supports a combined client credential without exposing it elsewhere', () => {
  assert.deepEqual(credentialsFromEnv(env), { clientId: 'client', clientSecret: 'secret' });
});

test('accepts only HTTPS redirects owned by Credo', () => {
  assert.equal(safeCredoRedirect('https://ganvadeba.credo.ge/application/1'), 'https://ganvadeba.credo.ge/application/1');
  assert.throws(() => safeCredoRedirect('https://credo.ge.evil.example/application/1'), /unsafe redirect/);
  assert.throws(() => safeCredoRedirect('http://ganvadeba.credo.ge/application/1'), /unsafe redirect/);
});

test('starts each method with its own shop ID and returns the bank redirect', async () => {
  const calls = [];
  const http = async (config) => {
    calls.push(config);
    if (config.url.endsWith('/order')) return { data: { state: 0, data: { orderId: '11111111-1111-4111-8111-111111111111' } } };
    if (config.url.endsWith('/otp-send')) return { data: { state: 0, data: { redirectUrl: 'https://ganvadeba.credo.ge/application/1' } } };
    throw new Error(`Unexpected request: ${config.url}`);
  };
  http.post = async (url, body) => {
    calls.push({ url, data: body });
    return { data: { data: { token: 'token', expires: 3600 } } };
  };
  http.get = async () => ({ data: { title: 'Ring', variants: [{ id: 7, title: 'Default Title', price: 49000, available: true }] } });

  const client = createKirleCredoClient({ http, env, now: () => 1_000 });
  const result = await client.start({
    method: 'dakavi',
    personalNumber: '01010101010',
    items: [{ handle: 'ring', variantId: '7', quantity: 1 }],
    deliveryZone: 'tbilisi',
  });

  const orderCall = calls.find((call) => call.url?.endsWith('/order'));
  assert.equal(orderCall.data.shopId, 136571);
  assert.equal(orderCall.data.totalPrice, 498);
  assert.equal(result.redirectUrl, 'https://ganvadeba.credo.ge/application/1');
});

test('confirms OTP with a bearer token and preserves a safe redirect', async () => {
  const calls = [];
  const http = async (config) => {
    calls.push(config);
    return { data: { state: 0, data: { status: 'success', redirectUrl: 'https://ganvadeba.credo.ge/success' } } };
  };
  http.post = async () => ({ data: { data: { token: 'token', expires: 3600 } } });
  http.get = async () => { throw new Error('not used'); };
  const client = createKirleCredoClient({ http, env, now: () => 1_000 });

  const result = await client.confirm({ orderId: '11111111-1111-4111-8111-111111111111', otpCode: '1234' });
  assert.equal(result.redirectUrl, 'https://ganvadeba.credo.ge/success');
  assert.equal(calls[0].headers.Authorization, 'Bearer token');
});

