const crypto = require('crypto');
const querystring = require('node:querystring');

const CREDO_WIDGET_URL = 'https://ganvadeba.credo.ge/widget_api/index.php';
const DEFAULT_STOREFRONT = 'https://kirle.ge';
const ALLOWED_ORIGINS = new Set([
  'https://kirle.ge',
  'https://www.kirle.ge',
  'https://dew03c-js.myshopify.com',
]);

function envValue(env, name) {
  return String(env[name] || '').trim();
}

function secretFromEnv(env) {
  const secret = envValue(env, 'CREDO_KIRLE_SECRET')
    || envValue(env, 'CREDO_KIRLE_CLIENT_CREDENTIALS');
  if (!secret) throw new Error('Kirle Credo secret is not configured');
  return secret;
}

function shopIdFor(method, env) {
  const envName = method === 'dakavi'
    ? 'CREDO_KIRLE_DAKAVI_SHOP_ID'
    : 'CREDO_KIRLE_INSTALLMENT_SHOP_ID';
  const shopId = Number(envValue(env, envName));
  if (!Number.isInteger(shopId) || shopId <= 0) throw new Error(`Invalid ${envName}`);
  return shopId;
}

function cleanStorefront(value) {
  const parsed = new URL(value || DEFAULT_STOREFRONT);
  if (parsed.protocol !== 'https:') throw new Error('KIRLE storefront must use HTTPS');
  return parsed.origin;
}

function safeCredoRedirect(value) {
  if (!value) return null;
  const parsed = new URL(value);
  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || (hostname !== 'credo.ge' && !hostname.endsWith('.credo.ge'))) {
    throw new Error('Credo returned an unsafe redirect URL');
  }
  return parsed.toString();
}

function isAllowedKirleOrigin(req) {
  const origin = String(req.get('origin') || '').trim();
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ALLOWED_ORIGINS.has(parsed.origin) || parsed.hostname.endsWith('.shopifypreview.com');
  } catch (_) {
    return false;
  }
}

function publicMessage(error) {
  if (error?.message === 'Credo returned an unsafe redirect URL') return error.message;
  return 'Credo-ს სერვისთან დაკავშირება ვერ მოხერხდა. სცადე მოგვიანებით.';
}

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 20) {
    throw new Error('Cart items are required');
  }
  return items.map((item) => {
    const handle = String(item?.handle || '').trim().toLowerCase();
    const variantId = String(item?.variantId || '').trim();
    const quantity = Number(item?.quantity || 1);
    if (!/^[a-z0-9][a-z0-9-]{0,199}$/.test(handle)) throw new Error('Invalid product handle');
    if (!/^\d{1,30}$/.test(variantId)) throw new Error('Invalid variant');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error('Invalid quantity');
    return { handle, variantId, quantity };
  });
}

function addDelivery(products, deliveryZone) {
  const deliveryInTetri = deliveryZone === 'region' ? 1100 : 800;
  const result = products.map((product) => ({ ...product }));
  const target = result[0];
  if (target.amount > 1) {
    result.splice(0, 1,
      { ...target, amount: 1, price: target.price + deliveryInTetri },
      { ...target, amount: target.amount - 1 });
  } else {
    target.price += deliveryInTetri;
  }
  return result;
}

async function verifiedProducts(items, deliveryZone, http, storefront) {
  const normalized = normalizeItems(items);
  const products = await Promise.all(normalized.map(async (item) => {
    const response = await http.get(`${storefront}/products/${encodeURIComponent(item.handle)}.js`, {
      headers: { Accept: 'application/json' },
      timeout: 10000,
    });
    const product = response.data || {};
    const variant = (product.variants || []).find((candidate) => String(candidate.id) === item.variantId);
    if (!variant || variant.available === false) throw new Error('Product is unavailable');
    const unitPrice = Number(variant.price);
    if (!Number.isInteger(unitPrice) || unitPrice < 1) throw new Error('Invalid product price');
    const rawTitle = [product.title, variant.title === 'Default Title' ? '' : variant.title]
      .filter(Boolean).join(' - ');
    return {
      id: item.variantId,
      title: rawTitle.replace(/[^\x20-\x7E]/g, '').trim() || 'Product',
      amount: item.quantity,
      price: unitPrice,
      type: 0,
    };
  }));
  return addDelivery(products, deliveryZone);
}

function redirectFromResponse(response) {
  const refresh = response.headers?.refresh;
  return response.headers?.location
    || (refresh?.includes('url=') ? refresh.split('url=')[1] : null)
    || response.data?.URL
    || response.data?.data?.URL
    || null;
}

function createKirleCredoClient({ http, env = process.env }) {
  const storefront = cleanStorefront(envValue(env, 'KIRLE_STOREFRONT_URL') || DEFAULT_STOREFRONT);

  async function start({ method, items, deliveryZone }) {
    if (!['installment', 'dakavi'].includes(method)) throw new Error('Invalid Credo payment method');
    const products = await verifiedProducts(items, deliveryZone, http, storefront);
    const secret = secretFromEnv(env);
    const orderCode = `KIRLE_${Date.now()}`;
    const hashSource = products
      .map((product) => `${product.id}${product.title}${product.amount}${product.price}0`)
      .join('') + secret;
    const data = {
      merchantId: shopIdFor(method, env),
      orderCode,
      check: crypto.createHash('md5').update(hashSource).digest('hex'),
      installmentLength: method === 'dakavi' ? 8 : 4,
    };
    products.forEach((product, index) => {
      data[`products[${index}][id]`] = product.id;
      data[`products[${index}][title]`] = product.title;
      data[`products[${index}][amount]`] = product.amount;
      data[`products[${index}][price]`] = product.price;
      data[`products[${index}][type]`] = 0;
    });

    const response = await http.post(CREDO_WIDGET_URL, querystring.stringify(data), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      maxRedirects: 0,
      validateStatus: () => true,
      timeout: 15000,
    });
    const redirectUrl = safeCredoRedirect(redirectFromResponse(response));
    if (!redirectUrl) throw new Error('Credo redirect response is invalid');
    return { orderCode, redirectUrl };
  }

  return { start };
}

function registerKirleCredoRoutes(app, { http, env = process.env } = {}) {
  const client = createKirleCredoClient({ http: http || require('axios'), env });
  const guard = (req, res, next) => {
    if (!isAllowedKirleOrigin(req)) return res.status(403).json({ error: 'Origin is not allowed' });
    return next();
  };

  app.post('/api/kirle/credo/start', guard, async (req, res) => {
    try {
      return res.json(await client.start(req.body || {}));
    } catch (error) {
      const configurationError = /not configured|Invalid CREDO_KIRLE/.test(error.message);
      console.error('KIRLE CREDO START ERROR:', error.response?.status || error.message);
      return res.status(configurationError ? 503 : 502).json({ error: publicMessage(error) });
    }
  });
}

module.exports = {
  createKirleCredoClient,
  registerKirleCredoRoutes,
  safeCredoRedirect,
  secretFromEnv,
  shopIdFor,
};

