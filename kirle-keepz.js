const { randomUUID } = require('node:crypto');
const Keepz = require('./keepz');

const API_PATH = '/api/kirle/keepz';
const PUBLIC_API = 'https://api.ezzy.ge' + API_PATH;
const STOREFRONT = 'https://kirle.ge';
const SHOP = 'https://dew03c-js.myshopify.com';
const KEEPZ_ORDER = 'https://gateway.keepz.me/ecommerce-service/api/integrator/order';
const SUCCESS_TAG = 'KEEPZ-STATUS-SUCCESS';
const DRAFT_FIELDS = 'id tags totalPriceSet { shopMoney { amount currencyCode } }';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,199}$/;
const CHECKOUT_ORIGINS = new Set([STOREFRONT, 'https://www.kirle.ge', SHOP]);

function amountInTetri(value) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(value))) return NaN;
  return Math.round(Number(value) * 100);
}

function checkoutUrl(order) {
  const url = new URL(order.redirectUrl || order.paymentUrl || order.urlForQR || order.redirectUri);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      (url.hostname !== 'ecommerce.ufc.ge' && url.hostname !== 'keepz.me' && !url.hostname.endsWith('.keepz.me'))) {
    throw new Error('Unexpected KEEPZ redirect');
  }
  return url.href;
}

function checkoutInput(body) {
  const { items, customer, deliveryZone, totalInTetri, returnTo } = body || {};
  const name = typeof customer?.name === 'string' ? customer.name.trim() : '';
  const phone = typeof customer?.phone === 'string' ? customer.phone.replace(/\D/g, '') : '';
  const address = typeof customer?.address === 'string' ? customer.address.trim() : '';
  if (!name || name.length > 120 || !/^5\d{8}$/.test(phone) || !address || address.length > 255 ||
      !['tbilisi', 'region'].includes(deliveryZone) || !Array.isArray(items) || !items.length || items.length > 50 ||
      !Number.isSafeInteger(totalInTetri) || totalInTetri < 1 ||
      !(returnTo === 'cart' || (typeof returnTo === 'string' && HANDLE.test(returnTo) &&
        items.length === 1 && items[0]?.handle === returnTo))) {
    return null;
  }
  const valid = items.every(item => item && typeof item.handle === 'string' && HANDLE.test(item.handle) &&
    typeof item.variantId === 'string' && /^\d{1,20}$/.test(item.variantId) &&
    Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 100);
  if (!valid) return null;
  return { items, name, phone: '+995' + phone, address, deliveryZone, totalInTetri, returnTo };
}

function registerKirleKeepzRoutes(app, { http, env }) {
  let shopToken;
  let tokenExpires = 0;
  const enabled = () => env.KEEPZ_KIRLE_ENABLED === 'true';
  const tagFor = orderId => 'KIRLE-KEEPZ-' + orderId;

  async function graphql(query, variables) {
    if (!shopToken || tokenExpires <= Date.now()) {
      if (!env.SHOPIFY_KIRLE_CLIENT_ID || !env.SHOPIFY_KIRLE_CLIENT_SECRET) throw new Error('Missing KIRLE Shopify credentials');
      const { data } = await http.post(SHOP + '/admin/oauth/access_token', new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: env.SHOPIFY_KIRLE_CLIENT_ID,
        client_secret: env.SHOPIFY_KIRLE_CLIENT_SECRET,
      }).toString(), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
      if (!data.access_token) throw new Error('No KIRLE Shopify token');
      shopToken = data.access_token;
      tokenExpires = Date.now() + Math.max(0, Number(data.expires_in || 0) - 120) * 1000;
    }
    const { data } = await http.post(SHOP + '/admin/api/2026-07/graphql.json', { query, variables }, {
      headers: { 'X-Shopify-Access-Token': shopToken }, timeout: 12000,
    });
    if (data.errors?.length || !data.data) throw new Error('KIRLE Shopify request failed');
    return data.data;
  }

  async function draftFor(orderId) {
    const { draftOrders } = await graphql(
      `query Draft($query: String!) { draftOrders(first: 2, query: $query) { nodes { ${DRAFT_FIELDS} } } }`,
      { query: `tag:'${tagFor(orderId)}'` },
    );
    const matches = draftOrders.nodes.filter(draft => draft.tags.includes(tagFor(orderId)));
    return matches.length === 1 ? matches[0] : null;
  }

  async function keepzRequest(operation, payload) {
    const identifier = env.KEEPZ_INTEGRATOR_ID_KIRLE;
    if (!identifier || !env.KEEPZ_RECEIVER_ID_KIRLE || !env.KEEPZ_PUBLIC_KEY_KIRLE || !env.KEEPZ_PRIVATE_KEY_KIRLE) {
      throw new Error('Missing KIRLE KEEPZ credentials');
    }
    const keepz = new Keepz(env.KEEPZ_PUBLIC_KEY_KIRLE, env.KEEPZ_PRIVATE_KEY_KIRLE);
    const request = { identifier, ...keepz.encrypt({ ...payload, integratorId: identifier }), aes: true };
    const { data } = operation === 'create'
      ? await http.post(KEEPZ_ORDER, request, { timeout: 12000 })
      : await http.get(KEEPZ_ORDER + '/status', { params: request, timeout: 10000 });
    return keepz.decrypt(data.encryptedData, data.encryptedKeys);
  }

  app.post(API_PATH + '/order', async (req, res) => {
    if (!enabled()) return res.sendStatus(503);
    const origin = req.get('origin');
    if (origin && !CHECKOUT_ORIGINS.has(origin) && !/^https:\/\/[a-z0-9-]+\.shopifypreview\.com$/i.test(origin)) {
      return res.sendStatus(403);
    }
    const input = checkoutInput(req.body);
    if (!input) return res.status(400).json({ error: 'შეამოწმე შეკვეთის მონაცემები.' });
    try {
      const orderId = randomUUID();
      const delivery = input.deliveryZone === 'tbilisi' ? '8.00' : '11.00';
      const [firstName, ...lastName] = input.name.split(/\s+/);
      const mutation = `mutation DraftCreate($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) { draftOrder { ${DRAFT_FIELDS} } userErrors { field } }
      }`;
      const { draftOrderCreate } = await graphql(mutation, { input: {
        lineItems: input.items.map(item => ({ variantId: 'gid://shopify/ProductVariant/' + item.variantId, quantity: item.quantity })),
        shippingAddress: { firstName, lastName: lastName.join(' '), phone: input.phone, address1: input.address,
          countryCode: 'GE', city: input.deliveryZone === 'tbilisi' ? 'თბილისი' : 'რეგიონი' },
        shippingLine: { title: 'მიწოდება', priceWithCurrency: { amount: delivery, currencyCode: 'GEL' } },
        tags: ['KIRLE-KEEPZ', tagFor(orderId)],
        note: 'Keepz Order ID: ' + orderId,
      } });
      const money = draftOrderCreate.draftOrder?.totalPriceSet?.shopMoney;
      if (draftOrderCreate.userErrors.length || !money) throw new Error('KIRLE draft creation failed');
      if (money.currencyCode !== 'GEL' || amountInTetri(money.amount) !== input.totalInTetri) {
        return res.status(409).json({ error: 'შეკვეთის თანხა შეიცვალა. განაახლე გვერდი და სცადე თავიდან.' });
      }
      const returnUrl = PUBLIC_API + '/return?' + new URLSearchParams({ orderId, to: input.returnTo });
      const order = await keepzRequest('create', {
        integratorOrderId: orderId, amount: Number(money.amount), currency: 'GEL',
        receiverId: env.KEEPZ_RECEIVER_ID_KIRLE, receiverType: 'BRANCH', directLinkProvider: 'DEFAULT', language: 'KA',
        successRedirectUri: returnUrl + '&result=success', failRedirectUri: returnUrl + '&result=fail',
        callbackUri: PUBLIC_API + '/callback',
      });
      return res.json({ redirectUrl: checkoutUrl(order) });
    } catch (error) {
      console.error('KIRLE KEEPZ order failed', error.response?.status || error.code || 'configuration or upstream response');
      return res.status(502).json({ error: 'გადახდის დაწყება ვერ მოხერხდა. სცადე მოგვიანებით.' });
    }
  });

  app.post(API_PATH + '/callback', async (req, res) => {
    if (!enabled()) return res.sendStatus(503);
    const { integratorId, receiverId, integratorOrderId, status, amount, initialCurrency } = req.body || {};
    if (typeof integratorOrderId !== 'string' || !UUID.test(integratorOrderId) ||
        !env.KEEPZ_INTEGRATOR_ID_KIRLE || !env.KEEPZ_RECEIVER_ID_KIRLE ||
        integratorId !== env.KEEPZ_INTEGRATOR_ID_KIRLE || receiverId !== env.KEEPZ_RECEIVER_ID_KIRLE ||
        (initialCurrency && initialCurrency !== 'GEL')) return res.sendStatus(400);
    if (status !== 'SUCCESS') return res.sendStatus(200);
    try {
      const draft = await draftFor(integratorOrderId);
      const money = draft?.totalPriceSet?.shopMoney;
      if (!money || money.currencyCode !== 'GEL' || amountInTetri(money.amount) !== amountInTetri(amount)) {
        return res.sendStatus(409);
      }
      if (draft.tags.includes(SUCCESS_TAG)) return res.sendStatus(200);
      const verified = await keepzRequest('status', { integratorOrderId });
      if (verified.integratorOrderId !== integratorOrderId || verified.status !== 'SUCCESS') return res.sendStatus(409);
      const { tagsAdd } = await graphql(
        'mutation MarkPaid($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field } } }',
        { id: draft.id, tags: [SUCCESS_TAG] },
      );
      if (tagsAdd.userErrors.length) throw new Error('KIRLE draft status update failed');
      return res.sendStatus(200);
    } catch (error) {
      console.error('KIRLE KEEPZ callback failed', error.response?.status || error.code || 'upstream response');
      return res.sendStatus(502);
    }
  });

  app.get(API_PATH + '/return', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { orderId, to, result } = req.query;
    const productPath = typeof to === 'string' && HANDLE.test(to) ? '/products/' + to : '/';
    const destination = new URL(to === 'cart' ? '/cart' : productPath, STOREFRONT);
    let state = 'pending';
    if (enabled() && typeof orderId === 'string' && UUID.test(orderId)) {
      try {
        const draft = await draftFor(orderId);
        if (draft?.tags.includes(SUCCESS_TAG)) state = 'paid';
        else if (draft && result === 'fail') state = 'failed';
      } catch (_) {
        // A return redirect is still useful while Shopify or the callback is pending.
      }
    }
    destination.searchParams.set('keepz', state);
    return res.redirect(303, destination.href);
  });
}

module.exports = { registerKirleKeepzRoutes };
