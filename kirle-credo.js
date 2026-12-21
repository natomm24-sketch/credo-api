const crypto = require('crypto');

const DEFAULT_API_BASE = 'https://openapigateway.credo.ge';
const DEFAULT_STOREFRONT = 'https://kirle.ge';
const ALLOWED_ORIGINS = new Set([
  'https://kirle.ge',
  'https://www.kirle.ge',
  'https://dew03c-js.myshopify.com',
]);

function envValue(env, name) {
  return String(env[name] || '').trim();
}

function credentialsFromEnv(env) {
  const clientId = envValue(env, 'CREDO_KIRLE_CLIENT_ID');
  const clientSecret = envValue(env, 'CREDO_KIRLE_CLIENT_SECRET');
  if (clientId && clientSecret) return { clientId, clientSecret };

  const combined = envValue(env, 'CREDO_KIRLE_CLIENT_CREDENTIALS');
  const separator = combined.indexOf(':');
  if (separator > 0 && separator < combined.length - 1) {
    return {
      clientId: combined.slice(0, separator),
      clientSecret: combined.slice(separator + 1),
    };
  }

  throw new Error('Kirle Credo credentials are not configured');
}

function shopIdFor(method, env) {
  const envName = method === 'dakavi'
    ? 'CREDO_KIRLE_DAKAVI_SHOP_ID'
    : 'CREDO_KIRLE_INSTALLMENT_SHOP_ID';
  const shopId = Number(envValue(env, envName));
  if (!Number.isInteger(shopId) || shopId <= 0) throw new Error(`Invalid ${envName}`);
  return shopId;
}

function cleanApiBase(value) {
  const parsed = new URL(value || DEFAULT_API_BASE);
  if (parsed.protocol !== 'https:') throw new Error('Credo API must use HTTPS');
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
  const status = error?.response?.status;
  const payload = error?.response?.data;
  const validation = Array.isArray(payload?.validationErrors)
    ? payload.validationErrors.filter(Boolean).join(' ')
    : '';
  const message = validation || payload?.detailsMessage || payload?.message;
  if (status && message) return String(message).slice(0, 300);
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

async function verifiedOrder(items, http, storefront) {
  const normalized = normalizeItems(items);
  const lines = await Promise.all(normalized.map(async (item) => {
    const response = await http.get(`${storefront}/products/${encodeURIComponent(item.handle)}.js`, {
      headers: { Accept: 'application/json' },
      timeout: 10000,
    });
    const product = response.data || {};
    const variant = (product.variants || []).find((candidate) => String(candidate.id) === item.variantId);
    if (!variant || variant.available === false) throw new Error('Product is unavailable');
    const unitPrice = Number(variant.price);
    if (!Number.isInteger(unitPrice) || unitPrice < 1) throw new Error('Invalid product price');
    return {
      title: [product.title, variant.title === 'Default Title' ? '' : variant.title].filter(Boolean).join(' — '),
      quantity: item.quantity,
      lineTotal: unitPrice * item.quantity,
    };
  }));

  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  return {
    productsName: lines.map((line) => `${line.title} × ${line.quantity}`).join(', ').slice(0, 500),
    totalPrice: subtotal / 100,
  };
}

function responseData(payload) {
  if (payload?.state && Number(payload.state) !== 0) {
    const error = new Error(payload.detailsMessage || payload.message || 'Credo request failed');
    error.response = { status: 400, data: payload };
    throw error;
  }
  return payload?.data || {};
}

function createKirleCredoClient({ http, env = process.env, now = Date.now }) {
  const apiBase = cleanApiBase(envValue(env, 'CREDO_KIRLE_API_BASE') || DEFAULT_API_BASE);
  const storefront = cleanApiBase(envValue(env, 'KIRLE_STOREFRONT_URL') || DEFAULT_STOREFRONT);
  let tokenCache = null;

  async function token() {
    if (tokenCache && tokenCache.expiresAt > now() + 30000) return tokenCache.value;
    const credentials = credentialsFromEnv(env);
    const response = await http.post(`${apiBase}/open-api-auth/api/v1/token`, credentials, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 12000,
    });
    const value = response.data?.data?.token;
    if (!value) throw new Error('Credo token response is invalid');
    const expires = Math.max(60, Number(response.data?.data?.expires) || 3600);
    tokenCache = { value, expiresAt: now() + expires * 1000 };
    return value;
  }

  async function request(method, path, body) {
    const accessToken = await token();
    const response = await http({
      method,
      url: `${apiBase}${path}`,
      data: body,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      timeout: 15000,
    });
    return responseData(response.data);
  }

  async function start({ method, personalNumber, items, deliveryZone }) {
    if (!['installment', 'dakavi'].includes(method)) throw new Error('Invalid Credo payment method');
    const normalizedPersonalNumber = String(personalNumber || '').replace(/\D/g, '');
    if (!/^\d{11}$/.test(normalizedPersonalNumber)) throw new Error('Invalid personal number');
    const order = await verifiedOrder(items, http, storefront);
    const deliveryPrice = deliveryZone === 'region' ? 11 : 8;
    const orderCode = `KIRLE-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const application = await request('post', '/open-api-installment/api/v1/installments/order', {
      shopId: shopIdFor(method, env),
      orderCode,
      personalNumber: normalizedPersonalNumber,
      productsName: order.productsName,
      totalPrice: order.totalPrice + deliveryPrice,
      lang: 'ka',
    });
    if (!application.orderId) throw new Error('Credo order response is invalid');
    const otp = await request('post', '/open-api-installment/api/v1/installments/otp-send', {
      orderId: application.orderId,
      lang: 'ka',
    });
    return {
      orderId: application.orderId,
      orderCode,
      mobileNumber: otp.mobileNumber || null,
      redirectUrl: safeCredoRedirect(otp.redirectUrl),
      requiresOtp: !otp.redirectUrl,
    };
  }

  async function confirm({ orderId, otpCode }) {
    const normalizedOrderId = String(orderId || '').trim();
    const normalizedOtp = String(otpCode || '').replace(/\D/g, '');
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(normalizedOrderId)) throw new Error('Invalid Credo order');
    if (!/^\d{4,8}$/.test(normalizedOtp)) throw new Error('Invalid OTP');
    const result = await request('post', '/open-api-installment/api/v1/installments/otp-confirm', {
      orderId: normalizedOrderId,
      otpCode: Number(normalizedOtp),
      lang: 'ka',
    });
    return {
      status: result.status || null,
      reason: result.reason || null,
      redirectUrl: safeCredoRedirect(result.redirectUrl),
    };
  }

  return { start, confirm };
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

  app.post('/api/kirle/credo/confirm', guard, async (req, res) => {
    try {
      return res.json(await client.confirm(req.body || {}));
    } catch (error) {
      const configurationError = /not configured|Invalid CREDO_KIRLE/.test(error.message);
      console.error('KIRLE CREDO CONFIRM ERROR:', error.response?.status || error.message);
      return res.status(configurationError ? 503 : 502).json({ error: publicMessage(error) });
    }
  });
}

module.exports = {
  createKirleCredoClient,
  credentialsFromEnv,
  registerKirleCredoRoutes,
  safeCredoRedirect,
  shopIdFor,
};

