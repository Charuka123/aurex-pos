/**
 * ============================================================================
 * AUREX POS v6.2 — 2-IN-1 UNIFIED CLOUDFLARE WORKER (STOREFRONT + GEMINI AI)
 * Deployed URL: https://aurex-pos.charukasithum999.workers.dev
 * ============================================================================
 * ROUTES HANDLED BY THIS SINGLE FREE WORKER:
 *   GET  /shop/{slug}     -> Google SEO (SSR) Isolated Shop Webpage (1 Shop = 1 Page)
 *   GET  /sitemap.xml     -> Auto-updating Google Search Sitemap (never empty)
 *   GET  /robots.txt      -> Search engine indexing rules
 *   POST /api/order       -> Stock-validated Order Request -> Shop POS + Live Status
 *   GET  /api/order-status-> Live customer order verification status tracker
 *   POST /api/ai          -> Secure Gemini AI Proxy (with turn sanitization & fallback)
 *   GET  /api/ai/test     -> Live Gemini API Key & Model diagnostic test
 * ============================================================================
 */

const FIRESTORE_PROJECT = 'aurex-pos';
const FS_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT}/databases/(default)/documents`;
const DEFAULT_AI_MODEL = 'gemini-flash-latest';
const PREFERRED_FAST_MODELS = ['gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-3-flash'];
const DEPRECATED_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash', 'gemini-1.5-pro']);
let discoveredCache = { keyHash: '', expiresAt: 0, models: [] };
let lastWorkingModel = '';
const GOOGLE_VERIFY = 'SGHjq3gc9xMNQsQ1w42gOx97MMe5R-WNpd-mqtT4M5k';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function fromFsValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ('mapValue' in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) o[k] = fromFsValue(val);
    return o;
  }
  return null;
}

function parseFsDoc(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = fromFsValue(v);
  return out;
}

function toFsValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsValue) } };
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) fields[k] = toFsValue(v);
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Gemini REST API strictly requires:
 * 1) First content turn MUST be role === 'user'
 * 2) Consecutive turns MUST alternate user / model (no duplicate adjacent roles)
 */
function sanitizeGeminiContents(rawContents) {
  if (!Array.isArray(rawContents)) return [];
  const clean = [];
  for (const turn of rawContents) {
    if (!turn || !Array.isArray(turn.parts) || !turn.parts.length) continue;
    const role = turn.role === 'model' ? 'model' : 'user';
    if (clean.length === 0 && role !== 'user') continue; // Drop leading welcome 'model' turn!
    const validParts = turn.parts.filter(p => p && (typeof p.text === 'string' && p.text.trim() !== '' || p.inline_data || p.inlineData));
    if (!validParts.length) continue;
    if (clean.length > 0 && clean[clean.length - 1].role === role) {
      clean[clean.length - 1].parts = clean[clean.length - 1].parts.concat(validParts);
    } else {
      clean.push({ role, parts: validParts });
    }
  }
  return clean;
}

/**
 * Live Model Auto-Discovery via Google AI Studio ListModels API.
 * Automatically picks the newest active Gemini Flash model allowed for this API key
 * so deprecated models (404 "no longer available to new users") NEVER break Aurex AI!
 */
function scoreModel(id) {
  const s = id.toLowerCase();
  // Exclude non-text / specialized models
  if (/(embed|imagen|veo|tts|audio|image|robotics|computer-use|deep-research|aqa|bisection|learnlm|live)/.test(s)) return -1;
  if (!s.startsWith('gemini')) return -1;

  let score = 0;
  // Prefer Flash models (fastest + highest free-tier quota for POS chat & bill vision)
  if (s.includes('flash')) score += 1000;
  if (s.includes('flash-latest')) score += 250;
  if (s.includes('lite')) score -= 40;
  if (s.includes('pro')) score += 400;

  // Version priority (higher version = newer & not deprecated)
  const vm = s.match(/gemini-(\d+(?:\.\d+)?)/);
  if (vm) score += parseFloat(vm[1]) * 120;

  // Prefer stable over preview/exp slightly, unless preview is newer version
  if (s.includes('exp')) score -= 35;
  if (s.includes('preview')) score -= 15;
  if (s.includes('thinking')) score -= 30;
  return score;
}

async function discoverStudioModels(apiKey, forceRefresh = false) {
  const keySig = apiKey.slice(0, 8) + ':' + apiKey.slice(-6);
  if (!forceRefresh && discoveredCache.keyHash === keySig && Date.now() < discoveredCache.expiresAt && discoveredCache.models.length) {
    return discoveredCache.models;
  }
  try {
    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`;
    const r = await fetch(listUrl);
    if (!r.ok) return [];
    const data = await r.json();
    const list = (data.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .map(id => ({ id, score: scoreModel(id) }))
      .filter(x => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map(x => x.id);

    if (list.length) {
      discoveredCache = { keyHash: keySig, expiresAt: Date.now() + 10 * 60 * 1000, models: list };
    }
    return list;
  } catch (e) {
    return [];
  }
}

async function callGeminiWithFallback(apiKey, requestedModel, payload, forceDiscover = false) {
  const modelsToTry = [];

  // 1) Instant fast-path: reuse cached working model (1-2s latency, zero wasted 404 hops!)
  if (!forceDiscover && lastWorkingModel) {
    modelsToTry.push(lastWorkingModel);
  }
  // 2) Honor explicit non-deprecated requested model
  if (requestedModel && !DEPRECATED_MODELS.has(requestedModel) && !modelsToTry.includes(requestedModel)) {
    modelsToTry.push(requestedModel);
  }
  // 3) Preferred fast active models (gemini-flash-latest & gemini-3.5-flash-lite)
  for (const m of PREFERRED_FAST_MODELS) {
    if (!modelsToTry.includes(m)) modelsToTry.push(m);
  }

  let firstStatus = 500;
  let firstData = null;
  const attempts = [];

  const tryStudioModels = async (list) => {
    for (const m of list) {
      const studioUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      try {
        const gRes = await fetch(studioUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const rawTxt = await gRes.text();
        let data = {};
        try { data = JSON.parse(rawTxt); } catch (e) { data = { error: { message: rawTxt.slice(0, 180) } }; }

        if (gRes.ok) {
          lastWorkingModel = m;
          return { ok: true, status: 200, model: m, endpoint: 'studio', data };
        }
        const errMsg = data?.error?.message || `HTTP ${gRes.status}`;
        attempts.push(`studio/${m} [${gRes.status}]: ${errMsg.slice(0, 90)}`);
        if (!firstData) { firstStatus = gRes.status; firstData = data; }
        if (gRes.status === 401 || gRes.status === 403) return { stopAuth: true };
      } catch (err) {
        attempts.push(`studio/${m} [NET]: ${err.message || 'Fetch error'}`);
        if (!firstData) { firstStatus = 502; firstData = { error: { message: err.message || 'Upstream fetch error' } }; }
      }
    }
    return null;
  };

  // Fast pass first (no slow ListModels call unless fast pass fails!)
  const fastHit = await tryStudioModels(modelsToTry.slice(0, 4));
  if (fastHit && fastHit.ok) return fastHit;

  // Discovery fallback ONLY if fast models didn't succeed
  if (!fastHit?.stopAuth) {
    const discovered = await discoverStudioModels(apiKey, forceDiscover);
    const extra = discovered.filter(m => !modelsToTry.includes(m) && !DEPRECATED_MODELS.has(m)).slice(0, 4);
    const discHit = await tryStudioModels(extra);
    if (discHit && discHit.ok) return { ...discHit, discovered: discovered.slice(0, 6) };
  }

  return {
    ok: false,
    status: firstStatus,
    data: firstData || { error: { message: 'No Gemini models responded' } },
    attempts
  };
}

async function handleGeminiTest(env) {
  const apiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return jsonRes({ ok: false, error: 'GEMINI_API_KEY secret is not set in Cloudflare Worker Settings -> Variables & Secrets.' }, 500);
  }
  const t0 = Date.now();
  const res = await callGeminiWithFallback(apiKey, DEFAULT_AI_MODEL, {
    contents: [{ role: 'user', parts: [{ text: 'Reply with only the word: OK' }] }]
  }, true);
  if (res.ok) {
    const reply = (res.data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
    return jsonRes({
      ok: true,
      model: res.model,
      latencyMs: Date.now() - t0,
      reply,
      availableModels: res.discovered || []
    });
  }
  const primaryMsg = res.data?.error?.message || JSON.stringify(res.data).slice(0, 200);
  return jsonRes({
    ok: false,
    status: res.status,
    availableModels: res.discovered || [],
    error: `${primaryMsg} | Discovered: ${(res.discovered || []).join(', ') || 'None'} | Tried: ${(res.attempts || []).slice(0, 4).join(' ;; ')}`
  }, res.status);
}

async function handleGeminiAI(request, env) {
  try {
    const apiKey = String(env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return jsonRes({ error: 'Server missing GEMINI_API_KEY secret in Cloudflare Worker Settings' }, 500);
    }

    const body = await request.json();
    const { shopId, model, contents, systemInstruction, generationConfig } = body || {};

    if (!shopId || !Array.isArray(contents)) {
      return jsonRes({ error: 'Invalid payload: shopId and contents required' }, 400);
    }

    const cleanContents = sanitizeGeminiContents(contents);
    if (!cleanContents.length) {
      return jsonRes({ error: 'No valid user prompt found in contents' }, 400);
    }

    // Verify shop license & AI toggle for client shops (skip for Super Admin & Demo)
    if (shopId !== 'SUPER_ADMIN' && shopId !== 'DEMO-SANDBOX') {
      const vaultUrl = `${FS_BASE}/aurex_vault/${encodeURIComponent(shopId)}`;
      const authHdr = request.headers.get('Authorization');
      const vRes = await fetch(vaultUrl, authHdr ? { headers: { Authorization: authHdr } } : undefined);
      if (vRes.ok) {
        const vDoc = await vRes.json();
        const f = vDoc.fields || {};
        const status = f.status?.stringValue || 'active';
        const expiresAt = Number(f.expiresAt?.integerValue || f.expiresAt?.doubleValue || 0);
        const aiFlag = f.features?.mapValue?.fields?.ai?.booleanValue;

        if (status === 'suspended' || (expiresAt > 0 && Date.now() > expiresAt)) {
          return jsonRes({ error: 'Shop license expired or suspended' }, 403);
        }
        if (aiFlag === false) {
          return jsonRes({ error: 'AI feature is disabled for this shop' }, 403);
        }
      }
    }

    const payload = { contents: cleanContents };
    if (systemInstruction) payload.systemInstruction = systemInstruction;
    if (generationConfig) payload.generationConfig = generationConfig;

    const result = await callGeminiWithFallback(apiKey, model || DEFAULT_AI_MODEL, payload);
    if (result.ok) {
      return jsonRes({ ...result.data, _usedModel: result.model }, 200);
    }
    return jsonRes(result.data, result.status);
  } catch (err) {
    return jsonRes({ error: err.message || 'AI Proxy Error' }, 500);
  }
}

function renderStoreHTML(store, pageUrl) {
  const tc = store.themeColors || { bg: '#f6f7f9', card: '#ffffff', text: '#111827', accent: '#2563eb' };
  const bgLow = String(tc.bg || '#f6f7f9').toLowerCase();
  const defaultMode = (bgLow.startsWith('#0') || bgLow.startsWith('#1') || bgLow.startsWith('#2')) ? 'dark' : 'light';
  const accent = store.accentColor || tc.accent || '#2563eb';
  const accentOnBtn = (accent.toLowerCase() === '#f5b942' || accent.toLowerCase() === '#facc15' || accent.toLowerCase() === '#38bdf8') ? '#0b0e14' : '#ffffff';

  const rawProducts = Array.isArray(store.products) ? store.products : [];
  const products = [...rawProducts].sort((a, b) => Number(Boolean(b.inStock)) - Number(Boolean(a.inStock)));
  const categories = ['All', ...new Set(products.map(p => p.category || 'General'))];
  const inStockCount = products.filter(p => Boolean(p.inStock) && Number(p.stockQty ?? 99) > 0).length;
  const freeOver = Number(store.freeDeliveryOver || 0);
  const delFee = Number(store.deliveryFee || 0);
  const showInstallment = store.showInstallmentHint === true;

  const title = `${store.shopName}${store.city ? ' — ' + store.city : ''} | Online Store`;
  const desc = store.seoDescription || store.tagline || `Your trusted online store for ${store.shopName}. Live stock, genuine warranty & islandwide delivery.`;
  const warrantyTxt = store.warrantyPolicy || 'All items are inspected before dispatch. Contact us via WhatsApp with your Order # or POS Bill # for warranty & exchange assistance.';
  const aboutTxt = store.aboutText || `${store.shopName} brings you verified quality products with real-time shop inventory, transparent pricing, and direct customer support.`;

  const priceValidUntil = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  const fallbackImg = store.logoUrl || store.heroBannerUrl || '';
  const returnPolicyLd = {
    '@type': 'MerchantReturnPolicy',
    applicableCountry: 'LK',
    returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
    merchantReturnDays: 7,
    returnMethod: 'https://schema.org/ReturnInStore',
    returnFees: 'https://schema.org/FreeReturn'
  };
  const shippingLd = {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: delFee, currency: 'LKR' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'LK' },
    deliveryTime: {
      '@type': 'ShippingDeliveryTime',
      handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
      transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' }
    }
  };

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Store',
        name: store.shopName,
        description: desc,
        url: pageUrl,
        ...(fallbackImg ? { image: fallbackImg } : {}),
        ...(store.whatsapp ? { telephone: store.whatsapp } : {}),
        address: {
          '@type': 'PostalAddress',
          streetAddress: store.address || store.city || 'Sri Lanka',
          addressLocality: store.city || 'Sri Lanka',
          addressCountry: 'LK'
        }
      },
      ...products.slice(0, 40).map(p => {
        const pImg = p.imageUrl || fallbackImg;
        const pAvail = Boolean(p.inStock) && Number(p.stockQty ?? 99) > 0;
        return {
          '@type': 'Product',
          name: p.name,
          description: p.description || `${p.name} — available at ${store.shopName}${store.city ? ', ' + store.city : ''}.`,
          category: p.category || 'General',
          ...(p.sku ? { sku: p.sku } : {}),
          ...(pImg ? { image: [pImg] } : {}),
          brand: { '@type': 'Brand', name: store.shopName },
          offers: {
            '@type': 'Offer',
            url: pageUrl,
            priceCurrency: 'LKR',
            price: Number(p.price || 0).toFixed(2),
            priceValidUntil,
            availability: pAvail ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
            itemCondition: 'https://schema.org/NewCondition',
            seller: { '@type': 'Organization', name: store.shopName },
            hasMerchantReturnPolicy: returnPolicyLd,
            shippingDetails: shippingLd
          }
        };
      })
    ]
  };

  const safeClientData = JSON.stringify({
    slug: store.slug,
    shopName: store.shopName,
    whatsapp: store.whatsapp || '',
    defaultMode,
    deliveryFee: delFee,
    freeDeliveryOver: freeOver,
    showInstallment,
    allowCOD: store.allowCOD !== false,
    allowPickup: store.allowPickup !== false,
    showBankDetails: store.showBankDetails !== false,
    bankDetails: store.bankDetails || {},
    warrantyPolicy: warrantyTxt,
    aboutText: aboutTxt,
    address: store.address || '',
    city: store.city || '',
    hours: store.hours || '',
    googleMapsUrl: store.googleMapsUrl || '',
    products
  }).replace(/</g, '\\u003c').replace(/-->/g, '--\\u003e');

  const initials = (store.shopName || 'AX').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const waClean = String(store.whatsapp || '').replace(/\D/g, '').replace(/^0/, '94');

  const catIconSsr = (cat) => {
    const s = String(cat || '').toLowerCase();
    if (s === 'all') return '✨';
    if (s.includes('book') || s.includes('station') || s.includes('paper')) return '📚';
    if (s.includes('pen') || s.includes('art')) return '✏️';
    if (s.includes('watch')) return '⌚';
    if (s.includes('speak') || s.includes('audio') || s.includes('ear') || s.includes('head')) return '🎧';
    if (s.includes('phone') || s.includes('mobile') || s.includes('elec') || s.includes('charg') || s.includes('cable') || s.includes('power')) return '📱';
    if (s.includes('food') || s.includes('groc') || s.includes('rice') || s.includes('snack') || s.includes('dairy') || s.includes('oil') || s.includes('bev')) return '🛒';
    if (s.includes('med') || s.includes('pharm') || s.includes('health') || s.includes('vit')) return '💊';
    if (s.includes('cloth') || s.includes('fash') || s.includes('shoe') || s.includes('dress') || s.includes('shirt') || s.includes('denim')) return '👕';
    if (s.includes('tool') || s.includes('hard') || s.includes('auto') || s.includes('paint') || s.includes('plumb')) return '🔧';
    if (s.includes('beauty') || s.includes('salon') || s.includes('hair') || s.includes('skin')) return '💄';
    if (s.includes('gift') || s.includes('bag')) return '🎁';
    return '🛍️';
  };

  const clientScript = String.raw`
    const STORE = __STORE_JSON__;
    const LS_CART = 'aurex_web_cart_' + STORE.slug;
    const LS_WISH = 'aurex_web_wish_' + STORE.slug;
    const LS_THEME = 'aurex_web_theme_mode_' + STORE.slug;
    const LS_CUST = 'aurex_web_cust_info';

    let activeCat = 'All';
    let activeNav = 'home'; // home | deals | saved
    let sortBy = 'featured';
    let inStockOnly = false;
    let onSaleOnly = false;
    let viewMode = 'grid'; // grid | list
    let minPriceFilter = '';
    let maxPriceFilter = '';
    let selectedPayMethod = STORE.allowCOD ? 'Cash on Delivery' : (STORE.showBankDetails ? 'Bank Transfer' : 'Store Pickup');
    let cart = [];
    let wishlist = [];
    let compareIds = [];
    let trackingOrderNo = '';
    let pollTimer = null;
    let toastTimer = null;

    // Initialize Dual Dark / Light Theme (Honors customer's choice, falls back to shop default)
    function applyWebTheme(mode, silent) {
      const m = mode === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', m);
      try { localStorage.setItem(LS_THEME, m); } catch (e) {}
      const btn = document.getElementById('themeToggleBtn');
      if (btn) btn.innerHTML = m === 'dark' ? '<span>☀️</span><span class="hide-xs">Light</span>' : '<span>🌙</span><span class="hide-xs">Dark</span>';
      if (!silent) showToast(m === 'dark' ? '🌙 Dark Mode enabled' : '☀️ Light Mode enabled');
    }
    function toggleWebTheme() {
      const cur = document.documentElement.getAttribute('data-theme') || STORE.defaultMode || 'light';
      applyWebTheme(cur === 'dark' ? 'light' : 'dark', false);
    }
    (function initTheme() {
      let saved = '';
      try { saved = localStorage.getItem(LS_THEME) || ''; } catch (e) {}
      applyWebTheme(saved || STORE.defaultMode || 'light', true);
    })();

    try {
      const sw = JSON.parse(localStorage.getItem(LS_WISH) || '[]');
      if (Array.isArray(sw)) wishlist = sw;
    } catch (e) { wishlist = []; }

    try {
      const sc = JSON.parse(localStorage.getItem(LS_CART) || '[]');
      if (Array.isArray(sc)) {
        cart = sc.filter(function (c) {
          return STORE.products.some(function (p) { return p.id === c.id && p.inStock && maxStockFor(p) > 0; });
        });
      }
    } catch (e) { cart = []; }

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtRs(n) {
      return 'Rs. ' + Number(n || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtShortRs(n) {
      return 'Rs. ' + Number(n || 0).toLocaleString('en-LK', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    }

    function maxStockFor(p) {
      if (!p) return 0;
      if (typeof p.stockQty === 'number') return p.stockQty;
      return p.inStock ? 99 : 0;
    }

    function calcDiscPct(p) {
      const cp = Number(p.comparePrice || 0);
      const pr = Number(p.price || 0);
      if (cp > pr && pr > 0) return Math.round(((cp - pr) / cp) * 100);
      return 0;
    }

    function saveCart() { try { localStorage.setItem(LS_CART, JSON.stringify(cart)); } catch (e) {} }
    function saveWish() { try { localStorage.setItem(LS_WISH, JSON.stringify(wishlist)); } catch (e) {} }

    function showToast(msg, isErr) {
      const el = document.getElementById('webToast');
      if (!el) return;
      el.textContent = msg;
      el.className = 'toast show' + (isErr ? ' err' : '');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { el.className = 'toast'; }, 2400);
    }

    function copyText(txt, label) {
      if (!txt) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { showToast((label || 'Text') + ' copied!'); }).catch(function () {});
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
        showToast((label || 'Text') + ' copied!');
      }
    }

    function shareStoreLink() {
      const url = window.location.origin + window.location.pathname;
      if (navigator.share) {
        navigator.share({ title: STORE.shopName, text: 'Shop online at ' + STORE.shopName, url: url }).catch(function () {});
      } else {
        copyText(url, 'Store link');
      }
    }

    function shareProduct(id) {
      const p = STORE.products.find(function (x) { return x.id === id; });
      if (!p) return;
      const url = window.location.origin + window.location.pathname;
      const text = p.name + ' — ' + fmtRs(p.price) + ' at ' + STORE.shopName + ' ' + url;
      if (navigator.share) {
        navigator.share({ title: p.name, text: text, url: url }).catch(function () {});
      } else {
        copyText(text, 'Product details');
      }
    }

    function catIcon(cat) {
      const s = String(cat || '').toLowerCase();
      if (s === 'all') return '✨';
      if (s.includes('book') || s.includes('station') || s.includes('paper')) return '📚';
      if (s.includes('pen') || s.includes('art')) return '✏️';
      if (s.includes('watch')) return '⌚';
      if (s.includes('speak') || s.includes('audio') || s.includes('ear') || s.includes('head')) return '🎧';
      if (s.includes('phone') || s.includes('mobile') || s.includes('elec') || s.includes('charg') || s.includes('cable') || s.includes('power')) return '📱';
      if (s.includes('food') || s.includes('groc') || s.includes('rice') || s.includes('snack') || s.includes('dairy') || s.includes('oil') || s.includes('bev')) return '🛒';
      if (s.includes('med') || s.includes('pharm') || s.includes('health') || s.includes('vit')) return '💊';
      if (s.includes('cloth') || s.includes('fash') || s.includes('shoe') || s.includes('dress') || s.includes('shirt') || s.includes('denim')) return '👕';
      if (s.includes('tool') || s.includes('hard') || s.includes('auto') || s.includes('paint') || s.includes('plumb')) return '🔧';
      if (s.includes('beauty') || s.includes('salon') || s.includes('hair') || s.includes('skin')) return '💄';
      if (s.includes('gift') || s.includes('bag')) return '🎁';
      return '🛍️';
    }

    function toggleWish(id, ev) {
      if (ev) ev.stopPropagation();
      const idx = wishlist.indexOf(id);
      if (idx >= 0) { wishlist.splice(idx, 1); showToast('Removed from Wishlist'); }
      else { wishlist.push(id); showToast('❤️ Added to Wishlist'); }
      saveWish();
      updateBadges();
      renderDealsRail();
      renderGrid();
    }

    function toggleCompare(id, ev) {
      if (ev) ev.stopPropagation();
      const idx = compareIds.indexOf(id);
      if (idx >= 0) {
        compareIds.splice(idx, 1);
        showToast('Removed from Compare');
      } else {
        if (compareIds.length >= 3) { showToast('Max 3 items in Compare — remove one first', true); return; }
        compareIds.push(id);
        showToast('⇄ Added to Compare (' + compareIds.length + '/3)');
      }
      updateBadges();
      renderGrid();
    }

    function openCompareModal() {
      const box = document.getElementById('compareBody');
      if (!box) return;
      const items = compareIds.map(function (id) { return STORE.products.find(function (p) { return p.id === id; }); }).filter(Boolean);
      if (!items.length) {
        box.innerHTML = '<div style="text-align:center;padding:28px 12px;color:var(--muted);">Tap <b>⇄</b> on up to 3 products to compare prices, discounts &amp; stock side-by-side!</div>';
      } else {
        box.innerHTML = '<div class="cmp-grid">' + items.map(function (p) {
          const disc = calcDiscPct(p);
          const maxQ = maxStockFor(p);
          const avail = Boolean(p.inStock) && maxQ > 0;
          return '<div class="cmp-col">'
            + '<button type="button" class="cmp-rm" data-pid="' + esc(p.id) + '" onclick="toggleCompare(this.dataset.pid);openCompareModal()">✕</button>'
            + '<div class="cmp-img">' + (p.imageUrl ? '<img src="' + esc(p.imageUrl) + '" alt="" />' : '<span style="font-size:32px;">' + catIcon(p.category) + '</span>') + '</div>'
            + '<div class="cmp-name">' + esc(p.name) + '</div>'
            + '<div class="cmp-price">' + fmtShortRs(p.price) + (disc > 0 ? ' <small style="color:#ef4444;">-' + disc + '%</small>' : '') + '</div>'
            + '<div class="cmp-row"><span>Category</span><b>' + esc(p.category || 'General') + '</b></div>'
            + '<div class="cmp-row"><span>Stock</span><b style="color:' + (avail ? '#10b981' : '#ef4444') + ';">' + (avail ? maxQ + ' left' : 'Out') + '</b></div>'
            + (p.description ? '<div class="cmp-desc">' + esc(p.description) + '</div>' : '')
            + '<button type="button" class="btn-add" style="margin-top:8px;" ' + (!avail ? 'disabled' : '') + ' data-pid="' + esc(p.id) + '" onclick="addCart(this.dataset.pid)">+ Add to Cart</button>'
            + '</div>';
        }).join('') + '</div>';
      }
      document.getElementById('compareModal').classList.add('open');
    }
    function closeCompareModal() { document.getElementById('compareModal').classList.remove('open'); }

    function openInfoModal(kind) {
      const title = document.getElementById('infoModalTitle');
      const body = document.getElementById('infoModalBody');
      if (!title || !body) return;
      if (kind === 'warranty') {
        title.textContent = '🛡️ Warranty & Return Policy';
        body.innerHTML = '<div class="info-sheet-card"><p style="white-space:pre-line;line-height:1.65;">' + esc(STORE.warrantyPolicy) + '</p></div>';
      } else if (kind === 'about') {
        title.textContent = '🏪 About ' + STORE.shopName;
        body.innerHTML = '<div class="info-sheet-card"><p style="white-space:pre-line;line-height:1.65;">' + esc(STORE.aboutText) + '</p>'
          + (STORE.address ? '<div style="margin-top:12px;">📍 <b>Address:</b> ' + esc(STORE.address) + (STORE.city ? ', ' + esc(STORE.city) : '') + '</div>' : '')
          + (STORE.hours ? '<div style="margin-top:6px;">🕒 <b>Hours:</b> ' + esc(STORE.hours) + '</div>' : '')
          + '</div>';
      } else {
        const waNum = String(STORE.whatsapp || '').replace(/\D/g, '').replace(/^0/, '94');
        title.textContent = '📞 Contact ' + STORE.shopName;
        body.innerHTML = '<div class="info-sheet-card">'
          + (STORE.whatsapp ? '<div style="margin-bottom:8px;">📱 <b>Phone / WhatsApp:</b> <a href="tel:' + esc(STORE.whatsapp) + '" style="color:var(--accent);font-weight:800;text-decoration:none;">' + esc(STORE.whatsapp) + '</a></div>' : '')
          + (STORE.address ? '<div style="margin-bottom:8px;">📍 <b>Visit Us:</b> ' + esc(STORE.address) + (STORE.city ? ', ' + esc(STORE.city) : '') + '</div>' : '')
          + (STORE.hours ? '<div style="margin-bottom:10px;">🕒 <b>Open Hours:</b> ' + esc(STORE.hours) + '</div>' : '')
          + (STORE.googleMapsUrl ? '<a class="btn-sec" style="display:block;text-align:center;text-decoration:none;" href="' + esc(STORE.googleMapsUrl) + '" target="_blank">🗺️ Open Google Maps Directions</a>' : '')
          + (waNum ? '<a class="btn-wa" href="https://wa.me/' + waNum + '?text=' + encodeURIComponent('Hi ' + STORE.shopName + ', I have an inquiry from your online store.') + '" target="_blank">💬 Chat on WhatsApp</a>' : '')
          + '</div>';
      }
      document.getElementById('infoModal').classList.add('open');
    }
    function closeInfoModal() { document.getElementById('infoModal').classList.remove('open'); }

    function setNav(mode) {
      activeNav = mode;
      document.querySelectorAll('.bnav-btn, .dnav-link').forEach(function (b) {
        b.classList.toggle('active', b.dataset.nav === mode);
      });
      const secLbl = document.getElementById('gridTitle');
      if (secLbl) {
        secLbl.textContent = mode === 'deals' ? '🔥 Flash Deals & Offers'
          : mode === 'saved' ? '❤️ Your Wishlist'
          : (activeCat === 'All' ? 'Shop All Products' : activeCat);
      }
      const hero = document.getElementById('heroSec');
      if (hero) hero.style.display = mode === 'home' ? 'block' : 'none';
      const dealsWrap = document.getElementById('dealsSection');
      if (dealsWrap) dealsWrap.style.display = (mode === 'home' && getDealsList().length > 0) ? 'block' : 'none';
      renderGrid();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function setCat(c) {
      activeCat = c;
      if (activeNav !== 'home') setNav('home');
      document.querySelectorAll('.cat-tile').forEach(function (b) { b.classList.toggle('active', b.dataset.cat === c); });
      const secLbl = document.getElementById('gridTitle');
      if (secLbl) secLbl.textContent = c === 'All' ? 'Shop All Products' : c;
      renderGrid();
    }

    function setSort(v) { sortBy = v; renderGrid(); }
    function setViewMode(m) {
      viewMode = m;
      document.getElementById('vmGrid')?.classList.toggle('active', m === 'grid');
      document.getElementById('vmList')?.classList.toggle('active', m === 'list');
      const g = document.getElementById('grid');
      if (g) g.classList.toggle('list-view', m === 'list');
    }

    function toggleInStockOnly() {
      inStockOnly = !inStockOnly;
      document.getElementById('stockOnlyBtn')?.classList.toggle('active', inStockOnly);
      renderGrid();
    }

    function toggleOnSaleOnly() {
      onSaleOnly = !onSaleOnly;
      document.getElementById('saleOnlyBtn')?.classList.toggle('active', onSaleOnly);
      renderGrid();
    }

    function applyPriceFilter() {
      minPriceFilter = document.getElementById('minP')?.value || '';
      maxPriceFilter = document.getElementById('maxP')?.value || '';
      renderGrid();
    }

    function clearSearch() {
      const q = document.getElementById('q');
      if (q) { q.value = ''; q.focus(); }
      renderGrid();
    }

    function getDealsList() {
      return STORE.products.filter(function (p) {
        const avail = Boolean(p.inStock) && maxStockFor(p) > 0;
        return avail && (Boolean(p.isFeatured) || calcDiscPct(p) > 0);
      });
    }

    function renderDealsRail() {
      const sec = document.getElementById('dealsSection');
      const rail = document.getElementById('dealsRail');
      if (!sec || !rail) return;
      const deals = getDealsList();
      if (!deals.length || activeNav !== 'home') { sec.style.display = 'none'; return; }
      sec.style.display = 'block';
      rail.innerHTML = deals.slice(0, 14).map(function (p) {
        const disc = calcDiscPct(p);
        const maxQ = maxStockFor(p);
        const pctLeft = Math.min(100, Math.max(18, Math.round((maxQ / 15) * 100)));
        const media = p.imageUrl
          ? '<img src="' + esc(p.imageUrl) + '" alt="' + esc(p.name) + '" loading="lazy" onerror="this.style.display=\'none\'" />'
          : '<div class="p-ph"><span>' + catIcon(p.category) + '</span></div>';
        return '<div class="deal-card" data-pid="' + esc(p.id) + '" onclick="openProductDetail(this.dataset.pid)">'
          + '<div class="dc-img">' + media
            + (disc > 0 ? '<span class="disc-badge">-' + disc + '%</span>' : '<span class="hot-badge">🔥 HOT</span>')
          + '</div>'
          + '<div class="dc-body">'
            + '<div class="dc-name">' + esc(p.name) + '</div>'
            + '<div class="dc-price">' + fmtShortRs(p.price) + '</div>'
            + (disc > 0 ? '<div class="dc-old">' + fmtShortRs(p.comparePrice) + '</div>' : '<div class="dc-old" style="opacity:0;">.</div>')
            + '<div class="urg-bar"><div class="urg-fill" style="width:' + pctLeft + '%;"></div></div>'
            + '<div class="urg-txt">' + (maxQ <= 5 ? '🔥 Only ' + maxQ + ' left!' : '✓ Ready to ship') + '</div>'
          + '</div></div>';
      }).join('');
    }

    function renderGrid() {
      const qEl = document.getElementById('q');
      const q = (qEl ? qEl.value : '').toLowerCase().trim();
      const clr = document.getElementById('qClear');
      if (clr) clr.style.display = q ? 'flex' : 'none';

      const minP = minPriceFilter !== '' ? Number(minPriceFilter) : null;
      const maxP = maxPriceFilter !== '' ? Number(maxPriceFilter) : null;

      let list = STORE.products.filter(function (p) {
        const avail = Boolean(p.inStock) && maxStockFor(p) > 0;
        const pr = Number(p.price || 0);
        if (activeNav === 'saved' && wishlist.indexOf(p.id) < 0) return false;
        if (activeNav === 'deals' && !(Boolean(p.isFeatured) || calcDiscPct(p) > 0)) return false;
        if (inStockOnly && !avail) return false;
        if (onSaleOnly && calcDiscPct(p) <= 0) return false;
        if (minP !== null && !isNaN(minP) && pr < minP) return false;
        if (maxP !== null && !isNaN(maxP) && pr > maxP) return false;
        if (activeNav === 'home' && activeCat !== 'All' && (p.category || 'General') !== activeCat) return false;
        if (q && !(p.name || '').toLowerCase().includes(q) && !(p.sku || '').toLowerCase().includes(q) && !(p.category || '').toLowerCase().includes(q)) return false;
        return true;
      });

      if (sortBy === 'price_asc') list = [...list].sort(function (a, b) { return Number(a.price || 0) - Number(b.price || 0); });
      else if (sortBy === 'price_desc') list = [...list].sort(function (a, b) { return Number(b.price || 0) - Number(a.price || 0); });
      else if (sortBy === 'deals') list = [...list].sort(function (a, b) { return calcDiscPct(b) - calcDiscPct(a); });
      else if (sortBy === 'name') list = [...list].sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); });

      const countLbl = document.getElementById('resultCount');
      if (countLbl) countLbl.textContent = 'Showing ' + list.length + ' of ' + STORE.products.length + ' results';

      const grid = document.getElementById('grid');
      if (!grid) return;

      if (!list.length) {
        const emTxt = activeNav === 'saved' ? 'Your wishlist is empty — tap ♡ on products to save them!'
          : activeNav === 'deals' ? 'No flash deals active right now.'
          : 'Try adjusting your search or price filters.';
        grid.innerHTML = '<div class="empty-box"><div style="font-size:38px;margin-bottom:8px;">🛍️</div><div style="font-weight:800;font-size:15px;">No matching products</div><div style="font-size:12.5px;color:var(--muted);margin-top:4px;">' + emTxt + '</div><button type="button" class="btn-reset" onclick="resetFilters()">Reset All Filters</button></div>';
        return;
      }

      grid.innerHTML = list.map(function (p) {
        const maxQ = maxStockFor(p);
        const avail = Boolean(p.inStock) && maxQ > 0;
        const ic = cart.find(function (x) { return x.id === p.id; });
        const liked = wishlist.indexOf(p.id) >= 0;
        const inCmp = compareIds.indexOf(p.id) >= 0;
        const disc = calcDiscPct(p);
        const pidAttr = esc(p.id);
        const split3 = Math.round((Number(p.price || 0) / 3) * 100) / 100;

        const topLeftTag = disc > 0
          ? '<span class="disc-badge">-' + disc + '%</span>'
          : (p.isFeatured ? '<span class="hot-badge">🔥 HOT</span>' : '');

        const stockTag = !avail
          ? '<span class="sp-pill sp-out">Out of Stock</span>'
          : maxQ <= 5
            ? '<span class="sp-pill sp-low">Only ' + maxQ + ' left</span>'
            : '<span class="sp-pill sp-ok">In Stock</span>';

        const mediaHtml = p.imageUrl
          ? '<img src="' + esc(p.imageUrl) + '" alt="' + esc(p.name) + '" loading="lazy" onerror="this.style.display=\'none\'" />'
          : '<div class="p-ph"><span>' + catIcon(p.category) + '</span><small>' + esc(p.category || 'Item') + '</small></div>';

        const btnHtml = !avail
          ? '<button type="button" class="btn-add" disabled>Out of Stock</button>'
          : ic
            ? '<div class="qty-stepper" onclick="event.stopPropagation()">'
              + '<button type="button" class="qs-btn" data-pid="' + pidAttr + '" onclick="chQty(this.dataset.pid,-1)">−</button>'
              + '<span class="qs-val">' + ic.qty + '</span>'
              + '<button type="button" class="qs-btn" data-pid="' + pidAttr + '" onclick="chQty(this.dataset.pid,1)">+</button>'
              + '</div>'
            : '<button type="button" class="btn-add" data-pid="' + pidAttr + '" onclick="event.stopPropagation();addCart(this.dataset.pid)">Add to Cart</button>';

        return '<article class="card ' + (!avail ? 'oos' : '') + (ic ? ' in-cart' : '') + '" data-pid="' + pidAttr + '" onclick="openProductDetail(this.dataset.pid)">'
          + '<div class="pimg">'
            + mediaHtml
            + '<div class="pimg-tl">' + topLeftTag + '</div>'
            + '<div class="pimg-acts">'
              + '<button type="button" class="act-ico ' + (liked ? 'liked' : '') + '" data-pid="' + pidAttr + '" onclick="toggleWish(this.dataset.pid, event)" title="Wishlist">' + (liked ? '❤️' : '🤍') + '</button>'
              + '<button type="button" class="act-ico ' + (inCmp ? 'cmp-on' : '') + '" data-pid="' + pidAttr + '" onclick="toggleCompare(this.dataset.pid, event)" title="Compare">⇄</button>'
            + '</div>'
            + '<div class="pimg-bl">' + stockTag + '</div>'
          + '</div>'
          + '<div class="pbody">'
            + '<div>'
              + '<div class="pcat">' + esc(p.category || 'General') + '</div>'
              + '<h2 class="pname">' + esc(p.name) + '</h2>'
              + '<div class="prating"><span class="stars">★★★★★</span><span>Verified</span></div>'
            + '</div>'
            + '<div class="pfoot">'
              + '<div class="price-row">'
                + (disc > 0 ? '<span class="pold">' + fmtShortRs(p.comparePrice) + '</span>' : '')
                + '<span class="pprice">' + fmtShortRs(p.price) + '</span>'
              + '</div>'
              + (STORE.showInstallment ? '<div class="inst-line">or 3 × <b>' + fmtShortRs(split3) + '</b> Easy Pay</div>' : '')
              + btnHtml
            + '</div>'
          + '</div>'
          + '</article>';
      }).join('');
    }

    function resetFilters() {
      activeCat = 'All'; inStockOnly = false; onSaleOnly = false; sortBy = 'featured';
      minPriceFilter = ''; maxPriceFilter = '';
      const q = document.getElementById('q'); if (q) q.value = '';
      const s = document.getElementById('sortSel'); if (s) s.value = 'featured';
      const minE = document.getElementById('minP'); if (minE) minE.value = '';
      const maxE = document.getElementById('maxP'); if (maxE) maxE.value = '';
      document.getElementById('stockOnlyBtn')?.classList.remove('active');
      document.getElementById('saleOnlyBtn')?.classList.remove('active');
      document.querySelectorAll('.cat-tile').forEach(function (b, idx) { b.classList.toggle('active', idx === 0); });
      setNav('home');
    }

    function openProductDetail(id) {
      const p = STORE.products.find(function (x) { return x.id === id; });
      if (!p) return;
      const maxQ = maxStockFor(p);
      const avail = Boolean(p.inStock) && maxQ > 0;
      const ic = cart.find(function (x) { return x.id === p.id; });
      const disc = calcDiscPct(p);
      const liked = wishlist.indexOf(p.id) >= 0;
      const split3 = Math.round((Number(p.price || 0) / 3) * 100) / 100;
      const box = document.getElementById('prodDetailBody');
      if (!box) return;

      const waNum = String(STORE.whatsapp || '').replace(/\D/g, '').replace(/^0/, '94');
      const waAsk = 'https://wa.me/' + waNum + '?text=' + encodeURIComponent('Hi ' + STORE.shopName + ', is "' + p.name + '" (' + fmtShortRs(p.price) + ') available?');

      box.innerHTML = '<div class="pd-media">'
          + (p.imageUrl ? '<img src="' + esc(p.imageUrl) + '" alt="' + esc(p.name) + '" />' : '<div class="pd-ph">' + catIcon(p.category) + '</div>')
          + (disc > 0 ? '<span class="disc-badge lg">-' + disc + '% OFF</span>' : '')
          + '<button type="button" class="pd-wish ' + (liked ? 'liked' : '') + '" data-pid="' + esc(p.id) + '" onclick="toggleWish(this.dataset.pid, event);openProductDetail(this.dataset.pid)">' + (liked ? '❤️' : '🤍') + '</button>'
        + '</div>'
        + '<div class="pd-price-box">'
          + '<div>'
            + '<span class="pd-price">' + fmtRs(p.price) + '</span>'
            + (disc > 0 ? '<span class="pd-old">' + fmtRs(p.comparePrice) + '</span>' : '')
          + '</div>'
          + '<button type="button" class="btn-share-sm" data-pid="' + esc(p.id) + '" onclick="shareProduct(this.dataset.pid)">🔗 Share</button>'
        + '</div>'
        + (STORE.showInstallment ? '<div style="font-size:11.5px;color:var(--muted);margin-top:3px;">or 3 × <b>' + fmtRs(split3) + '</b> Easy Installments</div>' : '')
        + (disc > 0 ? '<div class="pd-save">🎉 You save ' + fmtShortRs(Number(p.comparePrice) - Number(p.price)) + ' (' + disc + '% OFF)</div>' : '')
        + '<h3 class="pd-name">' + esc(p.name) + '</h3>'
        + '<div class="pd-tags">'
          + '<span class="sp-pill ' + (!avail ? 'sp-out' : maxQ <= 5 ? 'sp-low' : 'sp-ok') + '">' + (!avail ? 'Out of Stock' : maxQ <= 5 ? '🔥 Only ' + maxQ + ' left' : '✓ In Stock (' + maxQ + ')') + '</span>'
          + '<span class="pd-cat">' + esc(p.category || 'General') + (p.sku ? ' • SKU: ' + esc(p.sku) : '') + '</span>'
        + '</div>'
        + (p.description ? '<p class="pd-desc">' + esc(p.description) + '</p>' : '')
        + '<div class="pd-perks"><span>✓ Live POS Inventory</span><span>✓ Genuine Store Warranty</span><span>✓ Fast Dispatch</span></div>'
        + '<div class="pd-footer-cta">'
          + (waNum ? '<a class="btn-wa-outline" href="' + waAsk + '" target="_blank">💬 WhatsApp</a>' : '')
          + (avail
            ? (ic
              ? '<div class="qty-stepper lg" style="flex:1;"><button type="button" class="qs-btn" data-pid="' + esc(p.id) + '" onclick="chQty(this.dataset.pid,-1);openProductDetail(this.dataset.pid)">−</button><span class="qs-val">' + ic.qty + ' in Cart</span><button type="button" class="qs-btn" data-pid="' + esc(p.id) + '" onclick="chQty(this.dataset.pid,1);openProductDetail(this.dataset.pid)">+</button></div><button type="button" class="btn-primary m0" style="flex:1;" onclick="closeProdDetail();openCheckout()">Checkout →</button>'
              : '<button type="button" class="btn-primary m0" style="flex:1.4;" data-pid="' + esc(p.id) + '" onclick="addCart(this.dataset.pid);openProductDetail(this.dataset.pid)">🛒 Add to Cart</button>')
            : '<button type="button" class="btn-primary m0" disabled style="flex:1.4;opacity:0.45;">Currently Out of Stock</button>')
        + '</div>';

      document.getElementById('prodDetailModal').classList.add('open');
    }
    function closeProdDetail() { document.getElementById('prodDetailModal').classList.remove('open'); }

    function addCart(id) {
      const p = STORE.products.find(function (x) { return x.id === id; });
      const maxQ = maxStockFor(p);
      if (!p || !p.inStock || maxQ <= 0) { showToast('Item is out of stock', true); return; }
      const ex = cart.find(function (x) { return x.id === id; });
      if (ex) {
        if (ex.qty >= maxQ) { showToast('Only ' + maxQ + ' available in stock', true); return; }
        ex.qty++;
      } else {
        cart.push({ id: p.id, name: p.name, price: Number(p.price || 0), imageUrl: p.imageUrl || '', qty: 1 });
      }
      saveCart();
      updateBadges();
      renderGrid();
      showToast('🛒 Added "' + p.name.slice(0, 24) + '"');
    }

    function chQty(id, d) {
      const i = cart.findIndex(function (x) { return x.id === id; });
      if (i < 0) return;
      const p = STORE.products.find(function (x) { return x.id === id; });
      const maxQ = maxStockFor(p);
      const next = cart[i].qty + d;
      if (next > maxQ) { showToast('Maximum available stock is ' + maxQ, true); return; }
      cart[i].qty = next;
      if (cart[i].qty <= 0) cart.splice(i, 1);
      saveCart();
      updateBadges();
      updateCheckout();
      renderGrid();
      if (!cart.length && document.getElementById('orderDone').style.display === 'none') closeCheckout();
    }

    function updateBadges() {
      const cnt = cart.reduce(function (s, x) { return s + x.qty; }, 0);
      const sub = cart.reduce(function (s, x) { return s + x.price * x.qty; }, 0);
      const bar = document.getElementById('cartBar');
      if (bar) bar.style.display = cnt > 0 ? 'flex' : 'none';
      ['hdrCartBadge', 'bnavCartBadge'].forEach(function (bid) {
        const b = document.getElementById(bid);
        if (b) { b.textContent = String(cnt); b.style.display = cnt > 0 ? 'flex' : 'none'; }
      });
      const hTot = document.getElementById('hdrCartAmt');
      if (hTot) hTot.textContent = fmtShortRs(sub);
      ['hdrWishBadge', 'bnavWishBadge'].forEach(function (bid) {
        const wb = document.getElementById(bid);
        if (wb) { wb.textContent = String(wishlist.length); wb.style.display = wishlist.length > 0 ? 'flex' : 'none'; }
      });
      const cb = document.getElementById('hdrCmpBadge');
      if (cb) { cb.textContent = String(compareIds.length); cb.style.display = compareIds.length > 0 ? 'flex' : 'none'; }
      const cc = document.getElementById('cartCount');
      const ct = document.getElementById('cartTotal');
      if (cc) cc.textContent = cnt + ' Item' + (cnt === 1 ? '' : 's');
      if (ct) ct.textContent = fmtShortRs(sub);
    }

    function selectPayMethod(method) {
      selectedPayMethod = method;
      document.querySelectorAll('.pay-opt').forEach(function (el) {
        el.classList.toggle('active', el.dataset.method === method);
      });
      const addrEl = document.getElementById('cAddr');
      if (addrEl) addrEl.placeholder = method === 'Store Pickup' ? 'Delivery Address (Optional for Store Pickup)' : 'Delivery Address *';
      updateCheckout();
    }

    function openCheckout() {
      if (!cart.length) { showToast('Your shopping cart is empty!'); return; }
      stopPoll();
      try {
        const saved = JSON.parse(localStorage.getItem(LS_CUST) || 'null');
        if (saved) {
          if (!document.getElementById('cName').value && saved.name) document.getElementById('cName').value = saved.name;
          if (!document.getElementById('cPhone').value && saved.phone) document.getElementById('cPhone').value = saved.phone;
          if (!document.getElementById('cAddr').value && saved.addr) document.getElementById('cAddr').value = saved.addr;
        }
      } catch (e) {}
      document.getElementById('modalTitle').textContent = 'Shopping Cart & Checkout';
      document.getElementById('checkoutBodyWrap').style.display = 'block';
      document.getElementById('orderDone').style.display = 'none';
      document.getElementById('checkoutModal').classList.add('open');
      selectPayMethod(selectedPayMethod);
    }
    function closeCheckout() { stopPoll(); document.getElementById('checkoutModal').classList.remove('open'); }

    function updateCheckout() {
      const itemsEl = document.getElementById('cartItems');
      if (!itemsEl) return;
      itemsEl.innerHTML = cart.map(function (x) {
        const pidAttr = esc(x.id);
        const liveP = STORE.products.find(function (p) { return p.id === x.id; });
        const thumb = (liveP && liveP.imageUrl) || x.imageUrl;
        return '<div class="cart-row">'
          + (thumb ? '<img class="cr-img" src="' + esc(thumb) + '" alt="" onerror="this.style.display=\'none\'" />' : '<div class="cr-img ph">🛍️</div>')
          + '<div class="cr-info"><div class="cr-name">' + esc(x.name) + '</div><div class="cr-sub">' + fmtShortRs(x.price) + ' × ' + x.qty + ' = <b>' + fmtShortRs(x.price * x.qty) + '</b></div></div>'
          + '<div class="qty-stepper sm">'
            + '<button type="button" class="qs-btn" data-pid="' + pidAttr + '" onclick="chQty(this.dataset.pid,-1)">−</button>'
            + '<span class="qs-val">' + x.qty + '</span>'
            + '<button type="button" class="qs-btn" data-pid="' + pidAttr + '" onclick="chQty(this.dataset.pid,1)">+</button>'
          + '</div></div>';
      }).join('');

      const sub = cart.reduce(function (s, x) { return s + x.price * x.qty; }, 0);
      const freeOver = Number(STORE.freeDeliveryOver || 0);
      const unlockedFree = freeOver > 0 && sub >= freeOver;
      const del = (selectedPayMethod === 'Store Pickup' || unlockedFree) ? 0 : Number(STORE.deliveryFee || 0);
      const tot = sub + del;

      const fBar = document.getElementById('freeDelBar');
      if (fBar) {
        if (freeOver > 0 && selectedPayMethod !== 'Store Pickup') {
          const pct = Math.min(100, Math.round((sub / freeOver) * 100));
          fBar.style.display = 'block';
          fBar.innerHTML = unlockedFree
            ? '<div class="fd-txt ok">🎉 FREE Delivery Unlocked!</div><div class="fd-track"><div class="fd-fill ok" style="width:100%;"></div></div>'
            : '<div class="fd-txt">🚚 Add <b>' + fmtShortRs(freeOver - sub) + '</b> more for <b>FREE Delivery</b></div><div class="fd-track"><div class="fd-fill" style="width:' + pct + '%;"></div></div>';
        } else {
          fBar.style.display = 'none';
        }
      }

      document.getElementById('totalsBox').innerHTML =
        '<div class="tot-row"><span>Items Subtotal</span><b>' + fmtRs(sub) + '</b></div>'
        + '<div class="tot-row"><span>Delivery Fee</span><b style="' + (del === 0 ? 'color:#10b981;' : '') + '">' + (del > 0 ? fmtRs(del) : 'FREE') + '</b></div>'
        + '<div class="tot-row grand"><span>Estimated Total</span><span>' + fmtRs(tot) + '</span></div>';

      const bh = document.getElementById('bankHint');
      if (bh) {
        if (selectedPayMethod === 'Bank Transfer' && STORE.bankDetails && STORE.bankDetails.accountNumber) {
          bh.style.display = 'block';
          const acc = String(STORE.bankDetails.accountNumber);
          bh.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;"><b>🏦 Bank Transfer Details</b><button type="button" class="btn-mini-copy" data-acc="' + esc(acc) + '" onclick="copyText(this.dataset.acc, \'Account No\')">Copy A/C</button></div>'
            + '<div>' + esc(STORE.bankDetails.bankName || '') + (STORE.bankDetails.branch ? ' (' + esc(STORE.bankDetails.branch) + ')' : '') + '</div>'
            + '<div>Name: <b>' + esc(STORE.bankDetails.accountName || '') + '</b></div>'
            + '<div>A/C No: <b style="font-family:monospace;color:var(--accent);font-size:13px;">' + esc(acc) + '</b></div>'
            + '<div style="font-size:11px;color:var(--muted);margin-top:4px;">⏳ Please transfer ONLY after shop confirms stock.</div>';
        } else {
          bh.style.display = 'none';
        }
      }
    }

    function renderLiveStatusUI(st) {
      const icon = document.getElementById('liveStIcon');
      const badge = document.getElementById('liveStBadge');
      const msg = document.getElementById('doneMsg');
      const note = document.getElementById('liveShopNote');
      const s1 = document.getElementById('step1');
      const s2 = document.getElementById('step2');
      const s3 = document.getElementById('step3');
      const status = (st && st.status) || 'pending';

      if (s1) s1.className = 'step done';
      if (s2) s2.className = status === 'pending' ? 'step active' : (status === 'cancelled' ? 'step fail' : 'step done');
      if (s3) s3.className = (status === 'confirmed' || status === 'accepted') ? 'step done' : (status === 'cancelled' ? 'step fail' : 'step');

      if (status === 'confirmed') {
        icon.textContent = '✅'; badge.className = 'st-badge st-confirmed'; badge.textContent = 'STOCK VERIFIED & ORDER CONFIRMED';
        msg.textContent = STORE.shopName + ' confirmed your order!' + (st.confirmedTotal ? ' Confirmed Total: ' + fmtRs(st.confirmedTotal) : '');
        note.style.color = '#10b981'; note.textContent = st.shopNote || 'Proceed with delivery or payment via WhatsApp.';
      } else if (status === 'accepted') {
        icon.textContent = '🧾'; badge.className = 'st-badge st-accepted'; badge.textContent = 'CONFIRMED & BILL ISSUED' + (st.billNo ? ' (' + st.billNo + ')' : '');
        msg.textContent = 'Order billed by ' + STORE.shopName + '!' + (st.confirmedTotal ? ' Final Total: ' + fmtRs(st.confirmedTotal) : '');
        note.style.color = '#10b981'; note.textContent = st.shopNote || 'Thank you for shopping with us!';
        stopPoll();
      } else if (status === 'cancelled') {
        icon.textContent = '❌'; badge.className = 'st-badge st-cancelled'; badge.textContent = 'ORDER DECLINED / OUT OF STOCK';
        msg.textContent = 'Sorry, ' + STORE.shopName + ' could not fulfill this order right now.';
        note.style.color = '#ef4444'; note.textContent = st.shopNote ? 'Reason: ' + st.shopNote : 'Some items may be out of stock.';
        stopPoll();
      } else {
        icon.textContent = '⏳'; badge.className = 'st-badge st-pending'; badge.textContent = 'WAITING FOR SHOP STOCK CHECK';
        msg.textContent = 'Order sent to ' + STORE.shopName + ' POS. Updates live once shop confirms stock.';
        note.style.color = 'var(--muted)'; note.textContent = 'Auto-checking live status every 8 seconds...';
      }
    }

    function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

    async function pollOrderStatus(manual) {
      if (!trackingOrderNo) return;
      try {
        const res = await fetch('/api/order-status?orderNo=' + encodeURIComponent(trackingOrderNo));
        if (res.ok) {
          const d = await res.json();
          if (d && d.status) { renderLiveStatusUI(d); if (manual) showToast('Live status refreshed'); }
        }
      } catch (e) {}
    }

    async function placeOrder() {
      const name = (document.getElementById('cName').value || '').trim();
      const phone = (document.getElementById('cPhone').value || '').trim();
      const addr = (document.getElementById('cAddr').value || '').trim();
      const note = (document.getElementById('cNote').value || '').trim();
      if (!name || !phone) { showToast('Please enter your Name and Phone number', true); return; }
      if (selectedPayMethod !== 'Store Pickup' && !addr) { showToast('Please enter your Delivery Address', true); return; }

      try { localStorage.setItem(LS_CUST, JSON.stringify({ name: name, phone: phone, addr: addr })); } catch (e) {}

      const sub = cart.reduce(function (s, x) { return s + x.price * x.qty; }, 0);
      const freeOver = Number(STORE.freeDeliveryOver || 0);
      const del = (selectedPayMethod === 'Store Pickup' || (freeOver > 0 && sub >= freeOver)) ? 0 : Number(STORE.deliveryFee || 0);
      const total = sub + del;

      const btn = document.getElementById('placeBtn');
      btn.disabled = true; btn.textContent = 'Sending Order Request...';

      try {
        const res = await fetch('/api/order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: STORE.slug, customerName: name, customerPhone: phone, customerAddress: addr, customerNote: note,
            paymentMethod: selectedPayMethod, items: cart, subtotal: sub, deliveryFee: del, total: total
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not submit order request');

        trackingOrderNo = data.orderNo;
        try { localStorage.setItem('aurex_last_order_' + STORE.slug, data.orderNo); } catch (e) {}

        const waNum = String(STORE.whatsapp || '').replace(/\D/g, '').replace(/^0/, '94');
        const nl = String.fromCharCode(10);
        const msgLines = [
          '*ORDER REQUEST — ' + STORE.shopName + '*',
          'Order #: *' + data.orderNo + '* (Pending Stock Check)',
          'Name: ' + name, 'Phone: ' + phone, addr ? 'Address: ' + addr : '', note ? 'Note: ' + note : '',
          'Payment: ' + selectedPayMethod, '----------------'
        ].concat(cart.map(function (i) {
          return '• ' + i.name + ' x' + i.qty + ' = ' + fmtRs(i.price * i.qty);
        })).concat([
          '----------------', '*EST. TOTAL: ' + fmtRs(data.total || total) + '*', '', 'Please confirm if items are in stock!'
        ]).filter(Boolean).join(nl);

        document.getElementById('modalTitle').textContent = 'Live Order Status';
        document.getElementById('checkoutBodyWrap').style.display = 'none';
        document.getElementById('orderDone').style.display = 'block';
        document.getElementById('liveOrderNo').textContent = 'Order #' + data.orderNo;
        document.getElementById('waConfirmBtn').href = 'https://wa.me/' + waNum + '?text=' + encodeURIComponent(msgLines);

        renderLiveStatusUI({ status: 'pending' });
        stopPoll();
        pollTimer = setInterval(function () { pollOrderStatus(false); }, 8000);

        cart = []; saveCart(); updateBadges(); renderGrid();
        showToast('Order ' + data.orderNo + ' sent!');
      } catch (e) {
        showToast(e.message || 'Could not send order', true);
      } finally {
        btn.disabled = false; btn.textContent = 'Place Order Request (Verify Stock)';
      }
    }

    function openTrackOrderModal() {
      const last = localStorage.getItem('aurex_last_order_' + STORE.slug) || '';
      document.getElementById('trackOrderInp').value = last;
      document.getElementById('trackResult').innerHTML = '';
      document.getElementById('trackModal').classList.add('open');
      if (last) trackManualOrder();
    }
    function closeTrackModal() { document.getElementById('trackModal').classList.remove('open'); }

    async function trackManualOrder() {
      const no = (document.getElementById('trackOrderInp').value || '').trim().toUpperCase();
      const box = document.getElementById('trackResult');
      if (!no) { box.innerHTML = '<p style="color:#ef4444;font-size:12.5px;text-align:center;">Please enter your Order Number.</p>'; return; }
      box.innerHTML = '<p style="color:var(--muted);font-size:12.5px;text-align:center;padding:12px;">Checking live status...</p>';
      try {
        const res = await fetch('/api/order-status?orderNo=' + encodeURIComponent(no));
        const d = await res.json();
        if (!res.ok || !d.status) throw new Error(d.error || 'Order not found');
        const cls = d.status === 'cancelled' ? 'st-cancelled' : (d.status === 'confirmed' || d.status === 'accepted') ? 'st-confirmed' : 'st-pending';
        const lbl = d.status === 'pending' ? 'WAITING FOR SHOP STOCK CHECK' : d.status === 'confirmed' ? 'STOCK CONFIRMED BY SHOP' : d.status === 'accepted' ? 'COMPLETED & BILL ISSUED' : 'CANCELLED / OUT OF STOCK';
        box.innerHTML = '<div class="status-card"><div class="st-badge ' + cls + '">' + lbl + '</div><div style="font-family:monospace;font-weight:900;font-size:15px;">' + esc(d.orderNo) + '</div>'
          + (d.confirmedTotal ? '<div style="margin-top:8px;font-weight:900;color:var(--accent);font-size:16px;">Total: ' + fmtRs(d.confirmedTotal) + '</div>' : '')
          + (d.billNo ? '<div style="font-size:12.5px;color:#10b981;font-weight:700;margin-top:4px;">POS Bill: ' + esc(d.billNo) + '</div>' : '')
          + (d.shopNote ? '<div style="font-size:12.5px;margin-top:8px;">' + esc(d.shopNote) + '</div>' : '') + '</div>';
      } catch (e) {
        box.innerHTML = '<p style="color:#ef4444;font-size:12.5px;text-align:center;padding:10px;">' + esc(e.message) + '</p>';
      }
    }

    async function hydrateLiveStock() {
      try {
        const res = await fetch('/api/store-live?slug=' + encodeURIComponent(STORE.slug));
        if (!res.ok) return;
        const live = await res.json();
        if (live && Array.isArray(live.products)) {
          STORE.products = live.products.sort(function (a, b) { return Number(Boolean(b.inStock)) - Number(Boolean(a.inStock)); });
          if (typeof live.deliveryFee === 'number') STORE.deliveryFee = live.deliveryFee;
          if (typeof live.freeDeliveryOver === 'number') STORE.freeDeliveryOver = live.freeDeliveryOver;
          renderDealsRail();
          renderGrid();
        }
      } catch (e) {}
    }

    updateBadges();
    renderDealsRail();
    renderGrid();
    hydrateLiveStock();
  `.replace('__STORE_JSON__', safeClientData);

  const catTilesHtml = categories.map((c, i) => {
    const cnt = c === 'All' ? products.length : products.filter(p => (p.category || 'General') === c).length;
    return `<button type="button" class="cat-tile ${i === 0 ? 'active' : ''}" data-cat="${escHtml(c)}" onclick="setCat(this.dataset.cat)">
      <div class="ct-ico">${catIconSsr(c)}</div>
      <span class="ct-lbl">${escHtml(c)}</span>
      <small>${cnt}</small>
    </button>`;
  }).join('');

  const payCardsHtml = [
    store.allowCOD !== false ? `<button type="button" class="pay-opt" data-method="Cash on Delivery" onclick="selectPayMethod(this.dataset.method)"><span class="po-ico">💵</span><span class="po-lbl">Cash on Delivery</span><small>${delFee > 0 ? '+Rs. ' + delFee : 'Free Delivery'}</small></button>` : '',
    store.showBankDetails !== false ? `<button type="button" class="pay-opt" data-method="Bank Transfer" onclick="selectPayMethod(this.dataset.method)"><span class="po-ico">🏦</span><span class="po-lbl">Bank Transfer</span><small>After Stock Check</small></button>` : '',
    store.allowPickup !== false ? `<button type="button" class="pay-opt" data-method="Store Pickup" onclick="selectPayMethod(this.dataset.method)"><span class="po-ico">🏪</span><span class="po-lbl">Store Pickup</span><small>Free • Ready Fast</small></button>` : ''
  ].filter(Boolean).join('');

  return `<!DOCTYPE html>
<html lang="en" data-theme="${defaultMode}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${escHtml(title)}</title>
  <meta name="description" content="${escHtml(desc)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${escHtml(pageUrl)}" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="${escHtml(title)}" />
  <meta property="og:description" content="${escHtml(desc)}" />
  <meta property="og:url" content="${escHtml(pageUrl)}" />
  ${(store.heroBannerUrl || store.logoUrl) ? `<meta property="og:image" content="${escHtml(store.heroBannerUrl || store.logoUrl)}" />` : ''}
  <script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet" />
  <style>
    /* DUAL LIGHT & DARK MODE TOKENS (Baloon.LK Modern Pro + Obsidian Dark) */
    :root, html[data-theme="light"] {
      --bg: #f6f7f9;
      --card: #ffffff;
      --surface: #f1f5f9;
      --text: #111827;
      --muted: #64748b;
      --border: #e5e7eb;
      --accent: ${accent};
      --accent-text: ${accentOnBtn};
      --shadow: 0 2px 12px rgba(15,23,42,0.06);
      --nav-bg: #ffffff;
    }
    html[data-theme="dark"] {
      --bg: #0b0e14;
      --card: #131822;
      --surface: #1b2230;
      --text: #f3f4f6;
      --muted: #94a3b8;
      --border: rgba(255,255,255,0.09);
      --accent: ${accent};
      --accent-text: ${accentOnBtn};
      --shadow: 0 8px 26px rgba(0,0,0,0.42);
      --nav-bg: #0f141e;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    body {
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: var(--bg); color: var(--text);
      line-height: 1.42; padding-bottom: 118px; min-height: 100vh;
      transition: background-color .2s, color .2s;
    }
    button, input, select { font-family: inherit; }
    .container { max-width: 1180px; margin: 0 auto; padding: 0 14px; }

    /* TOP UTILITY ANNOUNCEMENT BAR */
    .ribbon {
      background: #111827; color: #f8fafc; font-size: 11.5px; font-weight: 600;
      padding: 6px 14px; border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    .ribbon-inner { max-width: 1180px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .ribbon b { color: #facc15; }

    /* STICKY BALOON.LK-STYLE HEADER */
    .topbar {
      position: sticky; top: 0; z-index: 42;
      background: var(--card); border-bottom: 1px solid var(--border);
      box-shadow: 0 2px 14px rgba(0,0,0,0.05);
    }
    .topbar-main { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 0; }
    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; flex-shrink: 0; cursor: pointer; }
    .logo {
      width: 42px; height: 42px; border-radius: 12px;
      background: var(--accent); color: var(--accent-text);
      font-weight: 900; font-size: 16px; display: flex; align-items: center; justify-content: center;
      overflow: hidden; flex-shrink: 0; box-shadow: 0 4px 12px rgba(0,0,0,0.12);
    }
    .logo img { width: 100%; height: 100%; object-fit: cover; }
    .brand-txt { min-width: 0; }
    .brand-name-row { display: flex; align-items: center; gap: 5px; }
    .brand-txt h1 { font-size: 16px; font-weight: 900; letter-spacing: -0.3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 190px; }
    .ver-pill { background: rgba(16,185,129,0.16); color: #10b981; font-size: 9px; font-weight: 900; padding: 2px 6px; border-radius: 99px; }
    .live-sub { font-size: 10.5px; color: var(--muted); display: flex; align-items: center; gap: 5px; }
    .dot-live { width: 7px; height: 7px; border-radius: 99px; background: #10b981; display: inline-block; }

    /* DESKTOP INLINE SEARCH + MOBILE SECOND ROW SEARCH */
    .search-wrap { flex: 1; max-width: 480px; }
    .search-pill {
      display: flex; align-items: center; gap: 6px;
      background: var(--surface); border: 1.5px solid var(--border);
      border-radius: 99px; padding: 3px 4px 3px 14px; transition: border-color .15s;
    }
    .search-pill:focus-within { border-color: var(--accent); }
    .search-inp { flex: 1; min-width: 0; border: none; background: transparent; color: var(--text); font-size: 13.5px; outline: none; padding: 6px 0; }
    .search-clr { width: 24px; height: 24px; border-radius: 99px; border: none; background: var(--border); color: var(--muted); font-size: 11px; cursor: pointer; display: none; align-items: center; justify-content: center; }
    .search-go { border: none; border-radius: 99px; background: var(--accent); color: var(--accent-text); padding: 7px 14px; font-size: 12px; font-weight: 800; cursor: pointer; }
    @media(max-width: 780px) {
      .topbar-main { flex-wrap: wrap; gap: 8px; padding: 9px 0; }
      .search-wrap { order: 3; flex-basis: 100%; max-width: 100%; }
      .brand-txt h1 { max-width: 145px; }
    }

    .nav-acts { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .icon-btn {
      position: relative; height: 37px; padding: 0 10px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--surface); color: var(--text);
      font-size: 12px; font-weight: 700; cursor: pointer;
      display: inline-flex; align-items: center; gap: 5px; text-decoration: none;
    }
    .icon-btn.cart-hdr { background: var(--accent); color: var(--accent-text); border-color: var(--accent); font-weight: 900; padding: 0 12px; }
    .hdr-badge {
      display: none; min-width: 17px; height: 17px; padding: 0 4px;
      border-radius: 99px; background: #ef4444; color: #fff;
      font-size: 9.5px; font-weight: 900; align-items: center; justify-content: center;
    }
    .icon-btn.cart-hdr .hdr-badge { background: #111827; color: #fff; }
    @media(max-width: 640px) { .hide-xs { display: none; } }

    /* BALOON.LK HORIZONTAL MENU BAR (HOME | SHOP | DEALS | WARRANTY | ABOUT | CONTACT) */
    .desk-nav { background: var(--nav-bg); border-top: 1px solid var(--border); }
    .desk-nav-inner { display: flex; align-items: center; gap: 6px; overflow-x: auto; scrollbar-width: none; padding: 6px 0; }
    .desk-nav-inner::-webkit-scrollbar { display: none; }
    .dnav-link {
      border: none; background: transparent; color: var(--muted); font-size: 11.5px; font-weight: 800;
      text-transform: uppercase; letter-spacing: 0.35px; padding: 6px 11px; border-radius: 8px;
      cursor: pointer; white-space: nowrap; transition: all .15s;
    }
    .dnav-link:hover, .dnav-link.active { color: var(--accent); background: var(--surface); }

    /* HERO PROMO BANNER */
    .hero-banner {
      margin-top: 14px; border-radius: 18px; overflow: hidden; position: relative;
      background: linear-gradient(135deg, var(--accent) 0%, #0f172a 100%);
      color: #fff; min-height: 148px; display: flex; flex-direction: column; justify-content: flex-end;
      padding: 20px 18px; box-shadow: var(--shadow);
    }
    .hero-banner.has-img { min-height: 195px; }
    .hero-bg-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; }
    .hero-scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(11,14,20,0.18) 0%, rgba(11,14,20,0.82) 100%); z-index: 1; }
    .hero-content { position: relative; z-index: 2; }
    .promo-chip { display: inline-block; background: #facc15; color: #0b0e14; font-size: 10px; font-weight: 900; padding: 3px 10px; border-radius: 99px; margin-bottom: 6px; }
    .hero-title { font-size: 18px; font-weight: 900; line-height: 1.25; text-shadow: 0 2px 10px rgba(0,0,0,0.35); }
    .hero-meta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 9px; }
    .hmeta { font-size: 11px; font-weight: 600; background: rgba(255,255,255,0.16); backdrop-filter: blur(6px); padding: 4px 10px; border-radius: 99px; color: #fff; text-decoration: none; }

    /* TRUST FEATURES STRIP */
    .trust-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 10px; }
    @media(max-width: 640px) { .trust-strip { grid-template-columns: repeat(2, 1fr); } }
    .trust-item {
      background: var(--card); border: 1px solid var(--border); border-radius: 12px;
      padding: 9px 10px; display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 800;
    }
    .trust-item span { font-size: 17px; }
    .trust-item small { display: block; font-size: 9.5px; color: var(--muted); font-weight: 600; }

    /* CATEGORY ICON RAIL */
    .cat-rail { display: flex; gap: 9px; overflow-x: auto; padding: 13px 0 4px; scrollbar-width: none; }
    .cat-rail::-webkit-scrollbar { display: none; }
    .cat-tile {
      min-width: 78px; max-width: 96px; flex-shrink: 0;
      background: var(--card); border: 1.5px solid var(--border); border-radius: 14px;
      padding: 8px 6px; display: flex; flex-direction: column; align-items: center; gap: 4px;
      cursor: pointer; color: var(--text); transition: all .15s;
    }
    .cat-tile.active { border-color: var(--accent); box-shadow: 0 3px 12px rgba(0,0,0,0.08); }
    .ct-ico { width: 38px; height: 38px; border-radius: 11px; background: var(--surface); display: flex; align-items: center; justify-content: center; font-size: 18px; }
    .cat-tile.active .ct-ico { background: var(--accent); }
    .ct-lbl { font-size: 10.5px; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 76px; }
    .cat-tile small { font-size: 9.5px; color: var(--muted); font-weight: 700; }

    /* FLASH DEALS HORIZONTAL RAIL */
    .deals-sec { margin-top: 14px; background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 13px; box-shadow: var(--shadow); }
    .sec-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .sec-head h2 { font-size: 15px; font-weight: 900; }
    .see-all { border: none; background: transparent; color: var(--accent); font-size: 12px; font-weight: 800; cursor: pointer; }
    .deals-rail { display: flex; gap: 10px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: none; }
    .deals-rail::-webkit-scrollbar { display: none; }
    .deal-card { width: 152px; flex-shrink: 0; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; overflow: hidden; cursor: pointer; }
    .dc-img { aspect-ratio: 1/1; background: var(--bg); position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .dc-img img { width: 100%; height: 100%; object-fit: cover; }
    .dc-body { padding: 8px; }
    .dc-name { font-size: 11.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dc-price { font-size: 14px; font-weight: 900; color: var(--accent); margin-top: 2px; }
    .dc-old { font-size: 10.5px; color: var(--muted); text-decoration: line-through; }
    .urg-bar { height: 5px; border-radius: 99px; background: rgba(239,68,68,0.18); margin-top: 5px; overflow: hidden; }
    .urg-fill { height: 100%; background: linear-gradient(90deg, var(--accent), #ef4444); border-radius: 99px; }
    .urg-txt { font-size: 9.5px; font-weight: 800; color: #ef4444; margin-top: 3px; }

    /* BALOON.LK FILTER & TOOLBAR STRIP */
    .filter-bar {
      margin-top: 16px; background: var(--card); border: 1px solid var(--border);
      border-radius: 14px; padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .fb-left { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .grid-title { font-size: 15.5px; font-weight: 900; }
    .res-count { font-size: 11.5px; color: var(--muted); font-weight: 600; }
    .fb-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .chip-toggle {
      padding: 6px 10px; border-radius: 9px; border: 1px solid var(--border);
      background: var(--surface); color: var(--muted); font-size: 11px; font-weight: 700; cursor: pointer;
    }
    .chip-toggle.active { border-color: var(--accent); color: var(--accent); background: rgba(37,99,235,0.1); }
    .price-mini {
      width: 72px; padding: 6px 8px; border-radius: 9px; border: 1px solid var(--border);
      background: var(--surface); color: var(--text); font-size: 11px; font-weight: 700; outline: none;
    }
    .sort-sel { padding: 6px 10px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 11px; font-weight: 700; outline: none; }
    .vm-grp { display: inline-flex; border: 1px solid var(--border); border-radius: 9px; overflow: hidden; }
    .vm-btn { border: none; background: var(--surface); color: var(--muted); padding: 6px 9px; font-size: 12px; cursor: pointer; }
    .vm-btn.active { background: var(--accent); color: var(--accent-text); }

    /* BALOON.LK PRODUCT GRID + LIST VIEW */
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; margin-top: 12px; }
    @media(min-width: 640px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; } }
    @media(min-width: 960px) { .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
    .grid.list-view { grid-template-columns: 1fr; }
    .grid.list-view .card { flex-direction: row; align-items: stretch; }
    .grid.list-view .pimg { width: 132px; flex-shrink: 0; aspect-ratio: 1/1; }
    .grid.list-view .pbody { padding: 12px; }

    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 16px;
      overflow: hidden; display: flex; flex-direction: column; cursor: pointer;
      box-shadow: var(--shadow); transition: transform .15s, border-color .15s, box-shadow .15s;
    }
    .card:hover { transform: translateY(-2px); border-color: var(--accent); box-shadow: 0 10px 26px rgba(0,0,0,0.12); }
    .card.in-cart { border-color: var(--accent); border-width: 1.5px; }
    .card.oos { opacity: 0.6; }

    .pimg { aspect-ratio: 1/1; background: var(--surface); position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .pimg img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .28s; }
    .card:hover .pimg img { transform: scale(1.05); }
    .p-ph { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: var(--muted); }
    .p-ph span { font-size: 36px; }
    .p-ph small { font-size: 9.5px; font-weight: 800; text-transform: uppercase; opacity: 0.7; }

    .pimg-tl { position: absolute; top: 8px; left: 8px; z-index: 2; }
    .pimg-bl { position: absolute; bottom: 8px; left: 8px; z-index: 2; }
    .pimg-acts { position: absolute; top: 8px; right: 8px; z-index: 2; display: flex; flex-direction: column; gap: 5px; }
    .act-ico {
      width: 30px; height: 30px; border-radius: 99px; border: 1px solid rgba(255,255,255,0.2);
      background: rgba(15,23,42,0.58); color: #fff; backdrop-filter: blur(4px);
      display: flex; align-items: center; justify-content: center; font-size: 13px; cursor: pointer;
    }
    .act-ico.liked { background: #ffffff; color: #ef4444; }
    .act-ico.cmp-on { background: var(--accent); color: var(--accent-text); }

    .disc-badge { display: inline-block; background: #ef4444; color: #fff; font-size: 10.5px; font-weight: 900; padding: 3px 8px; border-radius: 99px; }
    .disc-badge.lg { position: absolute; top: 12px; left: 12px; font-size: 12px; padding: 4px 10px; }
    .hot-badge { display: inline-block; background: #f59e0b; color: #0b0e14; font-size: 10px; font-weight: 900; padding: 3px 8px; border-radius: 99px; }
    .sp-pill { display: inline-block; font-size: 9.5px; font-weight: 800; padding: 2px 7px; border-radius: 99px; }
    .sp-ok { background: rgba(16,185,129,0.92); color: #fff; }
    .sp-low { background: rgba(245,158,11,0.95); color: #0b0e14; }
    .sp-out { background: rgba(239,68,68,0.92); color: #fff; }

    .pbody { padding: 11px; display: flex; flex-direction: column; justify-content: space-between; gap: 8px; flex: 1; }
    .pcat { font-size: 9.5px; font-weight: 800; text-transform: uppercase; color: var(--muted); letter-spacing: 0.35px; }
    .pname { font-size: 13px; font-weight: 700; margin-top: 2px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.32; }
    .prating { display: flex; align-items: center; gap: 5px; margin-top: 4px; font-size: 10px; color: var(--muted); font-weight: 600; }
    .stars { color: #f59e0b; letter-spacing: -1px; font-size: 10.5px; }
    .pfoot { display: flex; flex-direction: column; gap: 6px; }
    .price-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
    .pold { font-size: 11px; color: var(--muted); text-decoration: line-through; }
    .pprice { font-size: 15.5px; font-weight: 900; color: var(--accent); letter-spacing: -0.2px; }
    .inst-line { font-size: 10px; color: var(--muted); }
    .inst-line b { color: var(--text); }

    .btn-add {
      width: 100%; padding: 9px; border: none; border-radius: 10px;
      background: var(--accent); color: var(--accent-text);
      font-weight: 800; font-size: 12px; cursor: pointer; transition: transform .1s;
    }
    .btn-add:active { transform: scale(0.97); }
    .btn-add:disabled { opacity: 0.4; cursor: not-allowed; }

    .qty-stepper {
      display: flex; align-items: center; justify-content: space-between;
      background: var(--surface); border: 1.5px solid var(--accent); border-radius: 10px; padding: 2px; gap: 4px;
    }
    .qty-stepper.lg { padding: 4px; border-radius: 12px; }
    .qs-btn { width: 29px; height: 27px; border: none; border-radius: 8px; background: var(--accent); color: var(--accent-text); font-weight: 900; font-size: 15px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
    .qs-val { font-size: 12.5px; font-weight: 900; min-width: 22px; text-align: center; }

    .empty-box { grid-column: 1 / -1; text-align: center; padding: 42px 18px; background: var(--card); border: 1px solid var(--border); border-radius: 18px; }
    .btn-reset { margin-top: 12px; padding: 10px 18px; border: none; border-radius: 11px; background: var(--accent); color: var(--accent-text); font-weight: 800; font-size: 12.5px; cursor: pointer; }

    /* BALOON.LK RICH FOOTER */
    .store-footer {
      margin-top: 28px; background: var(--card); border: 1px solid var(--border);
      border-radius: 18px; padding: 20px 18px; box-shadow: var(--shadow);
      display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 18px;
      font-size: 12px; color: var(--muted);
    }
    .sf-col h4 { color: var(--text); font-size: 13px; font-weight: 900; margin-bottom: 8px; }
    .sf-link { display: block; color: var(--muted); text-decoration: none; padding: 3px 0; cursor: pointer; background: none; border: none; font-size: 12px; text-align: left; }
    .sf-link:hover { color: var(--accent); }

    /* FLOATING CART BAR & BOTTOM APP NAV */
    .cart-bar {
      position: fixed; bottom: 68px; left: 12px; right: 12px; max-width: 540px; margin: 0 auto;
      background: var(--accent); color: var(--accent-text); border-radius: 15px; padding: 12px 16px;
      display: none; align-items: center; justify-content: space-between; font-weight: 900;
      cursor: pointer; box-shadow: 0 10px 30px rgba(0,0,0,0.32); z-index: 44;
    }
    .cb-left { display: flex; align-items: center; gap: 9px; font-size: 13.5px; }
    .cb-pill { background: #111827; color: #fff; padding: 3px 9px; border-radius: 99px; font-size: 11.5px; }
    .cb-right { font-size: 14.5px; display: flex; align-items: center; gap: 6px; }

    .bottom-nav { position: fixed; bottom: 0; left: 0; right: 0; z-index: 45; background: var(--card); border-top: 1px solid var(--border); padding-bottom: env(safe-area-inset-bottom, 0px); }
    .bnav-inner { max-width: 680px; margin: 0 auto; display: grid; grid-template-columns: repeat(5, 1fr); height: 58px; }
    .bnav-btn { position: relative; border: none; background: transparent; color: var(--muted); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; font-size: 10px; font-weight: 700; cursor: pointer; }
    .bnav-btn span.bi { font-size: 18px; line-height: 1; }
    .bnav-btn.active { color: var(--accent); font-weight: 900; }
    .bnav-badge { position: absolute; top: 5px; right: calc(50% - 19px); display: none; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 99px; background: #ef4444; color: #fff; font-size: 9.5px; font-weight: 900; align-items: center; justify-content: center; }

    /* MODALS + SLIDE-OVER CART DRAWER */
    .modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.72); backdrop-filter: blur(4px); display: none; align-items: flex-end; justify-content: center; z-index: 70; }
    .modal-bg.open { display: flex; }
    @media(min-width: 640px) {
      .modal-bg { align-items: center; padding: 18px; }
      .modal-bg.drawer { align-items: stretch; justify-content: flex-end; padding: 0; }
      .modal-bg.drawer .modal { border-radius: 22px 0 0 22px; max-height: 100vh; height: 100vh; max-width: 440px; }
    }
    .modal { background: var(--card); border: 1px solid var(--border); border-radius: 24px 24px 0 0; width: 100%; max-width: 520px; max-height: 92vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    @media(min-width: 640px) { .modal { border-radius: 22px; } }
    .modal-hdr { padding: 15px 18px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; }
    .modal-hdr h3 { font-size: 15.5px; font-weight: 900; }
    .close-btn { width: 32px; height: 32px; border-radius: 99px; border: 1px solid var(--border); background: var(--surface); color: var(--muted); font-size: 15px; cursor: pointer; }
    .modal-body { padding: 16px 18px 22px; overflow-y: auto; flex: 1; }

    .cmp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
    .cmp-col { position: relative; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
    .cmp-rm { position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; border-radius: 99px; border: none; background: #ef4444; color: #fff; font-size: 11px; cursor: pointer; }
    .cmp-img { aspect-ratio: 1/1; border-radius: 10px; overflow: hidden; background: var(--bg); display: flex; align-items: center; justify-content: center; }
    .cmp-img img { width: 100%; height: 100%; object-fit: cover; }
    .cmp-name { font-size: 12px; font-weight: 800; line-height: 1.3; }
    .cmp-price { font-size: 14px; font-weight: 900; color: var(--accent); }
    .cmp-row { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 4px; }
    .cmp-desc { font-size: 10.5px; color: var(--muted); }
    .info-sheet-card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 14px; font-size: 13px; }

    .pd-media { position: relative; width: 100%; aspect-ratio: 4/3; border-radius: 16px; overflow: hidden; background: var(--surface); margin-bottom: 12px; }
    .pd-media img { width: 100%; height: 100%; object-fit: cover; }
    .pd-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; font-size: 56px; }
    .pd-wish { position: absolute; top: 12px; right: 12px; width: 36px; height: 36px; border-radius: 99px; border: none; background: rgba(255,255,255,0.9); font-size: 16px; cursor: pointer; }
    .pd-price-box { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .pd-price { font-size: 22px; font-weight: 900; color: var(--accent); }
    .pd-old { font-size: 13.5px; color: var(--muted); text-decoration: line-through; margin-left: 8px; }
    .btn-share-sm { padding: 6px 11px; border-radius: 99px; border: 1px solid var(--border); background: var(--surface); color: var(--text); font-size: 11.5px; font-weight: 700; cursor: pointer; }
    .pd-save { display: inline-block; margin-top: 5px; font-size: 11.5px; font-weight: 800; color: #10b981; background: rgba(16,185,129,0.12); padding: 3px 9px; border-radius: 8px; }
    .pd-name { font-size: 18px; font-weight: 900; margin-top: 8px; line-height: 1.3; }
    .pd-tags { display: flex; align-items: center; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
    .pd-cat { font-size: 11.5px; color: var(--muted); font-weight: 700; }
    .pd-desc { font-size: 13px; color: var(--muted); margin-top: 10px; line-height: 1.5; background: var(--surface); padding: 10px 12px; border-radius: 12px; }
    .pd-perks { display: flex; gap: 10px; flex-wrap: wrap; margin: 12px 0; font-size: 11px; font-weight: 700; color: #10b981; }
    .pd-footer-cta { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
    .btn-wa-outline { padding: 13px 14px; border-radius: 12px; border: 1.5px solid #10b981; color: #10b981; font-weight: 800; font-size: 12.5px; text-decoration: none; white-space: nowrap; }

    .free-del-bar { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; margin-bottom: 10px; display: none; }
    .fd-txt { font-size: 11.5px; margin-bottom: 6px; }
    .fd-txt.ok { color: #10b981; font-weight: 800; }
    .fd-track { height: 6px; background: var(--border); border-radius: 99px; overflow: hidden; }
    .fd-fill { height: 100%; background: var(--accent); border-radius: 99px; transition: width .25s; }
    .fd-fill.ok { background: #10b981; }

    .cart-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--border); }
    .cr-img { width: 46px; height: 46px; border-radius: 10px; object-fit: cover; flex-shrink: 0; background: var(--surface); }
    .cr-img.ph { display: flex; align-items: center; justify-content: center; font-size: 20px; }
    .cr-info { flex: 1; min-width: 0; }
    .cr-name { font-size: 13px; font-weight: 700; }
    .cr-sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .totals-card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 11px 13px; margin: 10px 0; }
    .tot-row { display: flex; justify-content: space-between; font-size: 12.5px; padding: 3px 0; color: var(--muted); }
    .tot-row b { color: var(--text); }
    .tot-row.grand { border-top: 1px solid var(--border); margin-top: 5px; padding-top: 7px; font-size: 15.5px; font-weight: 900; color: var(--accent); }

    .sec-lbl { font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted); margin: 12px 0 6px; }
    .pay-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 7px; }
    .pay-opt { padding: 9px 6px; border-radius: 12px; border: 1.5px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; display: flex; flex-direction: column; align-items: center; text-align: center; gap: 2px; }
    .pay-opt .po-ico { font-size: 18px; }
    .pay-opt .po-lbl { font-size: 11px; font-weight: 800; }
    .pay-opt small { font-size: 9.5px; color: var(--muted); }
    .pay-opt.active { border-color: var(--accent); background: rgba(37,99,235,0.1); }

    .inp { width: 100%; padding: 11px 13px; border-radius: 12px; border: 1.5px solid var(--border); background: var(--surface); color: var(--text); font-size: 13px; margin-top: 7px; outline: none; }
    .inp:focus { border-color: var(--accent); }
    .bank-box { background: var(--surface); border: 1.5px dashed var(--accent); border-radius: 13px; padding: 11px 13px; margin-top: 10px; font-size: 12px; line-height: 1.6; }
    .btn-mini-copy { padding: 4px 10px; border-radius: 8px; border: none; background: var(--accent); color: var(--accent-text); font-size: 10.5px; font-weight: 800; cursor: pointer; }
    .notice-box { background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.38); border-radius: 12px; padding: 9px 11px; margin-top: 10px; font-size: 11.5px; }
    .btn-primary { width: 100%; padding: 13px; border: none; border-radius: 12px; background: var(--accent); color: var(--accent-text); font-weight: 900; font-size: 14px; cursor: pointer; margin-top: 12px; }
    .btn-primary.m0 { margin-top: 0; }
    .btn-wa { width: 100%; padding: 12px; border: none; border-radius: 12px; background: #10b981; color: #fff; font-weight: 800; font-size: 13.5px; text-decoration: none; display: block; text-align: center; margin-top: 9px; }
    .btn-sec { width: 100%; padding: 10px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); font-weight: 700; font-size: 12.5px; cursor: pointer; margin-top: 9px; }

    .steps { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 12px; }
    .step { padding: 7px 4px; border-radius: 10px; background: var(--surface); border: 1px solid var(--border); text-align: center; font-size: 10.5px; font-weight: 700; color: var(--muted); }
    .step.done { border-color: #10b981; color: #10b981; background: rgba(16,185,129,0.12); }
    .step.active { border-color: var(--accent); color: var(--accent); background: rgba(37,99,235,0.12); }
    .step.fail { border-color: #ef4444; color: #ef4444; background: rgba(239,68,68,0.12); }
    .status-card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 16px; text-align: center; }
    .st-badge { display: inline-block; padding: 5px 12px; border-radius: 99px; font-size: 11px; font-weight: 900; margin: 6px 0 8px; }
    .st-pending { background: rgba(245,158,11,0.18); color: #f59e0b; }
    .st-confirmed, .st-accepted { background: rgba(16,185,129,0.18); color: #10b981; }
    .st-cancelled { background: rgba(239,68,68,0.18); color: #ef4444; }

    .toast {
      position: fixed; top: 116px; left: 50%; transform: translateX(-50%) translateY(-16px);
      background: #111827; color: #fff; border: 1px solid var(--accent);
      padding: 9px 16px; border-radius: 99px; font-size: 12px; font-weight: 700;
      box-shadow: 0 10px 28px rgba(0,0,0,0.4); opacity: 0; pointer-events: none; transition: all .2s; z-index: 99;
      white-space: nowrap; max-width: 92vw; overflow: hidden; text-overflow: ellipsis;
    }
    .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
    .toast.err { border-color: #ef4444; background: #450a0a; }
  </style>
</head>
<body>
  <div class="ribbon">
    <div class="ribbon-inner">
      <span>${store.announcement ? escHtml(store.announcement) : ('⚡ Welcome to <b>' + escHtml(store.shopName) + '</b> — Genuine Products &amp; Live POS Stock')}</span>
      <span>${store.whatsapp ? '📞 ' + escHtml(store.whatsapp) : ''}${store.hours ? ' • 🕒 ' + escHtml(store.hours) : ''}</span>
    </div>
  </div>

  <header class="topbar">
    <div class="container">
      <div class="topbar-main">
        <div class="brand" onclick="resetFilters()">
          <div class="logo">${store.logoUrl ? `<img src="${escHtml(store.logoUrl)}" alt="${escHtml(store.shopName)}" />` : escHtml(initials)}</div>
          <div class="brand-txt">
            <div class="brand-name-row">
              <h1>${escHtml(store.shopName)}</h1>
              <span class="ver-pill">✓ Official</span>
            </div>
            <div class="live-sub"><span class="dot-live"></span><span>${inStockCount} live items${store.city ? ' • ' + escHtml(store.city) : ''}</span></div>
          </div>
        </div>

        <div class="search-wrap">
          <div class="search-pill">
            <input id="q" class="search-inp" type="search" placeholder="Search for products in ${escHtml(store.shopName)}..." oninput="renderGrid()" />
            <button id="qClear" type="button" class="search-clr" onclick="clearSearch()">✕</button>
            <button type="button" class="search-go" onclick="renderGrid()">Search</button>
          </div>
        </div>

        <div class="nav-acts">
          <button type="button" id="themeToggleBtn" class="icon-btn" onclick="toggleWebTheme()" title="Switch Dark / Light Mode"><span>🌙</span><span class="hide-xs">Dark</span></button>
          <button type="button" class="icon-btn hide-xs" onclick="openCompareModal()" title="Compare Products"><span>⇄</span><span id="hdrCmpBadge" class="hdr-badge">0</span></button>
          <button type="button" class="icon-btn hide-xs" onclick="setNav('saved')" title="Wishlist"><span>❤️</span><span id="hdrWishBadge" class="hdr-badge">0</span></button>
          <button type="button" class="icon-btn cart-hdr" onclick="openCheckout()"><span>🛒</span><span id="hdrCartBadge" class="hdr-badge">0</span><span id="hdrCartAmt" class="hide-xs" style="font-size:11.5px;">Rs. 0</span></button>
        </div>
      </div>
    </div>

    <div class="desk-nav">
      <div class="container desk-nav-inner">
        <button type="button" class="dnav-link active" data-nav="home" onclick="setNav('home')">Home</button>
        <button type="button" class="dnav-link" data-nav="deals" onclick="setNav('deals')">🔥 Flash Deals</button>
        <button type="button" class="dnav-link" data-nav="saved" onclick="setNav('saved')">Wishlist</button>
        <button type="button" class="dnav-link" onclick="openCompareModal()">Compare</button>
        <button type="button" class="dnav-link" onclick="openInfoModal('warranty')">Warranty Policy</button>
        <button type="button" class="dnav-link" onclick="openInfoModal('about')">About Us</button>
        <button type="button" class="dnav-link" onclick="openInfoModal('contact')">Contact Us</button>
        <button type="button" class="dnav-link" onclick="openTrackOrderModal()">📦 Track Order</button>
      </div>
    </div>
  </header>

  <main class="container">
    <section id="heroSec">
      <div class="hero-banner ${store.heroBannerUrl ? 'has-img' : ''}">
        ${store.heroBannerUrl ? `<img class="hero-bg-img" src="${escHtml(store.heroBannerUrl)}" alt="${escHtml(store.shopName)}" />` : ''}
        <div class="hero-scrim"></div>
        <div class="hero-content">
          <span class="promo-chip">${escHtml(store.promoBadge || '⚡ OFFICIAL ONLINE STORE')}</span>
          <div class="hero-title">${escHtml(store.tagline || ('Your trusted online store — ' + store.shopName))}</div>
          <div class="hero-meta">
            ${store.address ? `<span class="hmeta">📍 ${escHtml(store.address)}${store.city ? ', ' + escHtml(store.city) : ''}</span>` : ''}
            ${store.hours ? `<span class="hmeta">🕒 ${escHtml(store.hours)}</span>` : ''}
            ${store.googleMapsUrl ? `<a class="hmeta" href="${escHtml(store.googleMapsUrl)}" target="_blank">🗺️ Directions</a>` : ''}
          </div>
        </div>
      </div>

      <div class="trust-strip">
        <div class="trust-item"><span>⚡</span><div>Live POS Stock<small>Updated in real time</small></div></div>
        <div class="trust-item"><span>🚚</span><div>${freeOver > 0 ? 'Free Over Rs.' + freeOver.toLocaleString('en-LK') : (delFee === 0 ? 'Free Delivery' : 'Islandwide Delivery')}<small>Fast dispatch</small></div></div>
        <div class="trust-item"><span>🛡️</span><div>Genuine Warranty<small>Direct shop support</small></div></div>
        <div class="trust-item"><span>💵</span><div>Flexible Pay<small>COD / Bank / Pickup</small></div></div>
      </div>

      <div id="cats" class="cat-rail">${catTilesHtml}</div>
    </section>

    <section id="dealsSection" class="deals-sec" style="display:none;">
      <div class="sec-head">
        <h2>🔥 Flash Deals &amp; Special Offers</h2>
        <button type="button" class="see-all" onclick="setNav('deals')">View All Deals →</button>
      </div>
      <div id="dealsRail" class="deals-rail"></div>
    </section>

    <div class="filter-bar">
      <div class="fb-left">
        <span id="gridTitle" class="grid-title">Shop All Products</span>
        <span id="resultCount" class="res-count">Showing ${products.length} results</span>
      </div>
      <div class="fb-controls">
        <button id="stockOnlyBtn" type="button" class="chip-toggle" onclick="toggleInStockOnly()">✓ In Stock</button>
        <button id="saleOnlyBtn" type="button" class="chip-toggle" onclick="toggleOnSaleOnly()">🏷️ On Sale</button>
        <input id="minP" class="price-mini hide-xs" type="number" placeholder="Min Rs" oninput="applyPriceFilter()" />
        <input id="maxP" class="price-mini hide-xs" type="number" placeholder="Max Rs" oninput="applyPriceFilter()" />
        <select id="sortSel" class="sort-sel" onchange="setSort(this.value)">
          <option value="featured">Default Sorting</option>
          <option value="deals">Biggest % OFF</option>
          <option value="price_asc">Price: Low → High</option>
          <option value="price_desc">Price: High → Low</option>
          <option value="name">Name: A → Z</option>
        </select>
        <div class="vm-grp">
          <button id="vmGrid" type="button" class="vm-btn active" onclick="setViewMode('grid')" title="Grid View">⊞</button>
          <button id="vmList" type="button" class="vm-btn" onclick="setViewMode('list')" title="List View">☰</button>
        </div>
      </div>
    </div>

    <section id="grid" class="grid">
      ${products.map(p => {
        const qty = Number(p.stockQty ?? (p.inStock ? 99 : 0));
        const avail = Boolean(p.inStock) && qty > 0;
        const cp = Number(p.comparePrice || 0);
        const pr = Number(p.price || 0);
        const disc = (cp > pr && pr > 0) ? Math.round(((cp - pr) / cp) * 100) : 0;
        return `<article class="card ${!avail ? 'oos' : ''}" data-pid="${escHtml(p.id)}" onclick="openProductDetail(this.dataset.pid)">
          <div class="pimg">
            ${p.imageUrl ? `<img src="${escHtml(p.imageUrl)}" alt="${escHtml(p.name)}" loading="lazy" />` : `<div class="p-ph"><span>${catIconSsr(p.category)}</span><small>${escHtml(p.category || 'Item')}</small></div>`}
            <div class="pimg-tl">${disc > 0 ? `<span class="disc-badge">-${disc}%</span>` : (p.isFeatured ? '<span class="hot-badge">🔥 HOT</span>' : '')}</div>
            <div class="pimg-bl">${!avail ? '<span class="sp-pill sp-out">Out of Stock</span>' : qty <= 5 ? `<span class="sp-pill sp-low">Only ${qty} left</span>` : '<span class="sp-pill sp-ok">In Stock</span>'}</div>
          </div>
          <div class="pbody">
            <div><div class="pcat">${escHtml(p.category || 'General')}</div><h2 class="pname">${escHtml(p.name)}</h2><div class="prating"><span class="stars">★★★★★</span><span>Verified</span></div></div>
            <div class="pfoot">
              <div class="price-row">${disc > 0 ? `<span class="pold">Rs. ${cp.toLocaleString('en-LK')}</span>` : ''}<span class="pprice">Rs. ${pr.toLocaleString('en-LK')}</span></div>
              <button type="button" class="btn-add" ${!avail ? 'disabled' : ''} data-pid="${escHtml(p.id)}" onclick="event.stopPropagation();addCart(this.dataset.pid)">${avail ? 'Add to Cart' : 'Out of Stock'}</button>
            </div>
          </div>
        </article>`;
      }).join('')}
    </section>

    <footer class="store-footer">
      <div class="sf-col">
        <h4>${escHtml(store.shopName)}</h4>
        <p style="line-height:1.6;">${escHtml(aboutTxt)}</p>
      </div>
      <div class="sf-col">
        <h4>Quick Links</h4>
        <button type="button" class="sf-link" onclick="setNav('home')">• Home &amp; All Products</button>
        <button type="button" class="sf-link" onclick="setNav('deals')">• Flash Deals &amp; Offers</button>
        <button type="button" class="sf-link" onclick="openInfoModal('warranty')">• Warranty &amp; Return Policy</button>
        <button type="button" class="sf-link" onclick="openTrackOrderModal()">• Live Order Tracking</button>
      </div>
      <div class="sf-col">
        <h4>Contact &amp; Visit Us</h4>
        ${store.whatsapp ? `<a class="sf-link" href="https://wa.me/${escHtml(waClean)}" target="_blank">💬 WhatsApp: <b>${escHtml(store.whatsapp)}</b></a>` : ''}
        ${store.address ? `<div style="padding:3px 0;">📍 ${escHtml(store.address)}${store.city ? ', ' + escHtml(store.city) : ''}</div>` : ''}
        ${store.hours ? `<div style="padding:3px 0;">🕒 ${escHtml(store.hours)}</div>` : ''}
        ${store.googleMapsUrl ? `<a class="sf-link" href="${escHtml(store.googleMapsUrl)}" target="_blank" style="color:var(--accent);font-weight:800;">🗺️ Open in Google Maps →</a>` : ''}
      </div>
      ${store.showBankDetails && store.bankDetails?.accountNumber ? `
      <div class="sf-col">
        <h4>🏦 Direct Bank Transfer</h4>
        <div style="line-height:1.7;">
          ${escHtml(store.bankDetails.bankName || '')}${store.bankDetails.branch ? ' (' + escHtml(store.bankDetails.branch) + ')' : ''}<br/>
          <b>${escHtml(store.bankDetails.accountName || '')}</b><br/>
          A/C: <b style="color:var(--accent);font-family:monospace;">${escHtml(store.bankDetails.accountNumber)}</b>
        </div>
        <button type="button" class="btn-mini-copy" style="margin-top:6px;" data-acc="${escHtml(store.bankDetails.accountNumber)}" onclick="copyText(this.dataset.acc, 'Account No')">Copy A/C</button>
      </div>` : ''}
    </footer>
  </main>

  <div id="cartBar" class="cart-bar" onclick="openCheckout()">
    <div class="cb-left"><span id="cartCount" class="cb-pill">0 Items</span><span>View Cart</span></div>
    <div class="cb-right"><span id="cartTotal">Rs. 0</span><span>→</span></div>
  </div>

  <nav class="bottom-nav">
    <div class="bnav-inner">
      <button type="button" class="bnav-btn active" data-nav="home" onclick="setNav('home')"><span class="bi">🏠</span><span>Home</span></button>
      <button type="button" class="bnav-btn" data-nav="deals" onclick="setNav('deals')"><span class="bi">🔥</span><span>Deals</span></button>
      <button type="button" class="bnav-btn" data-nav="saved" onclick="setNav('saved')"><span class="bi">❤️</span><span>Saved</span><span id="bnavWishBadge" class="bnav-badge">0</span></button>
      <button type="button" class="bnav-btn" onclick="openCheckout()"><span class="bi">🛒</span><span>Cart</span><span id="bnavCartBadge" class="bnav-badge">0</span></button>
      <button type="button" class="bnav-btn" onclick="openTrackOrderModal()"><span class="bi">📦</span><span>Track</span></button>
    </div>
  </nav>

  <div id="prodDetailModal" class="modal-bg" onclick="if(event.target===this) closeProdDetail()">
    <div class="modal">
      <div class="modal-hdr"><h3>Product Quick View</h3><button type="button" class="close-btn" onclick="closeProdDetail()">✕</button></div>
      <div id="prodDetailBody" class="modal-body"></div>
    </div>
  </div>

  <div id="compareModal" class="modal-bg" onclick="if(event.target===this) closeCompareModal()">
    <div class="modal" style="max-width:680px;">
      <div class="modal-hdr"><h3>⇄ Compare Products</h3><button type="button" class="close-btn" onclick="closeCompareModal()">✕</button></div>
      <div id="compareBody" class="modal-body"></div>
    </div>
  </div>

  <div id="infoModal" class="modal-bg" onclick="if(event.target===this) closeInfoModal()">
    <div class="modal">
      <div class="modal-hdr"><h3 id="infoModalTitle">Store Info</h3><button type="button" class="close-btn" onclick="closeInfoModal()">✕</button></div>
      <div id="infoModalBody" class="modal-body"></div>
    </div>
  </div>

  <div id="checkoutModal" class="modal-bg drawer" onclick="if(event.target===this) closeCheckout()">
    <div class="modal">
      <div class="modal-hdr"><h3 id="modalTitle">Shopping Cart &amp; Checkout</h3><button type="button" class="close-btn" onclick="closeCheckout()">✕</button></div>
      <div class="modal-body">
        <div id="checkoutBodyWrap">
          <div id="freeDelBar" class="free-del-bar"></div>
          <div id="cartItems"></div>
          <div id="totalsBox" class="totals-card"></div>

          <div class="sec-lbl">1. Choose Delivery / Payment Method</div>
          <div class="pay-grid">${payCardsHtml}</div>
          <div id="bankHint" class="bank-box" style="display:none;"></div>

          <div class="sec-lbl">2. Your Delivery Details</div>
          <input id="cName" class="inp" placeholder="Your Full Name *" autocomplete="name" />
          <input id="cPhone" class="inp" type="tel" placeholder="Phone / WhatsApp Number *" autocomplete="tel" />
          <input id="cAddr" class="inp" placeholder="Delivery Address *" autocomplete="street-address" />
          <input id="cNote" class="inp" placeholder="Optional Note (color, size, delivery time)" />

          <div class="notice-box">⏳ <b>Stock Verification First:</b> Your order goes straight to <b>${escHtml(store.shopName)}</b> POS. Wait for confirmation before transferring to bank.</div>
          <button id="placeBtn" type="button" class="btn-primary" onclick="placeOrder()">Place Order Request (Verify Stock)</button>
        </div>

        <div id="orderDone" style="display:none;">
          <div class="steps">
            <div id="step1" class="step done">1. Sent</div>
            <div id="step2" class="step active">2. Stock Check</div>
            <div id="step3" class="step">3. Confirmed</div>
          </div>
          <div class="status-card">
            <div id="liveStIcon" style="font-size:36px;">⏳</div>
            <div id="liveStBadge" class="st-badge st-pending">WAITING FOR SHOP STOCK CHECK</div>
            <h3 id="liveOrderNo" style="font-family:monospace;font-size:16px;"></h3>
            <p id="doneMsg" style="font-size:12.5px;color:var(--muted);margin-top:6px;"></p>
            <p id="liveShopNote" style="font-size:12.5px;margin-top:10px;font-weight:700;"></p>
          </div>
          <button type="button" class="btn-sec" onclick="pollOrderStatus(true)">🔄 Refresh Live Status</button>
          <a id="waConfirmBtn" class="btn-wa" target="_blank">💬 Message Shop on WhatsApp</a>
        </div>
      </div>
    </div>
  </div>

  <div id="trackModal" class="modal-bg" onclick="if(event.target===this) closeTrackModal()">
    <div class="modal">
      <div class="modal-hdr"><h3>📦 Track Your Order</h3><button type="button" class="close-btn" onclick="closeTrackModal()">✕</button></div>
      <div class="modal-body">
        <input id="trackOrderInp" class="inp" placeholder="Enter Order # (e.g. WEB-123456)" style="font-family:monospace;text-transform:uppercase;margin-top:0;" />
        <button type="button" class="btn-primary" onclick="trackManualOrder()">Check Live Status</button>
        <div id="trackResult" style="margin-top:14px;"></div>
      </div>
    </div>
  </div>

  <div id="webToast" class="toast"></div>
  <script>${clientScript}</script>
</body>
</html>`;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    // 1A. Gemini AI Diagnostic Test Route (GET /api/ai/test)
    if (request.method === 'GET' && path === '/api/ai/test') {
      return handleGeminiTest(env);
    }

    // 1B. Gemini AI Proxy Route (POST /api/ai OR POST /)
    if (request.method === 'POST' && (path === '/api/ai' || path === '/')) {
      return handleGeminiAI(request, env);
    }

    // 2. Robots.txt for Google Search
    if (path === '/robots.txt') {
      return new Response(`User-agent: *\nAllow: /shop/\nSitemap: ${url.origin}/sitemap.xml\n`, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }

    // 3. Dynamic Google SEO Sitemap (NEVER empty — always valid XML for Google Search Console)
    if (path === '/sitemap.xml') {
      const res = await fetch(`${FS_BASE}/public_stores?pageSize=200`);
      const data = res.ok ? await res.json() : {};
      const shopUrls = (data.documents || []).map(parseFsDoc).filter(s => s.enabled && s.slug).map(s =>
        `  <url><loc>${escHtml(url.origin)}/shop/${escHtml(s.slug)}</loc><changefreq>daily</changefreq><priority>0.9</priority></url>`
      );
      const homeUrl = `  <url><loc>${escHtml(url.origin)}/</loc><changefreq>weekly</changefreq><priority>0.5</priority></url>`;
      const urls = shopUrls.length ? shopUrls.join('\n') : homeUrl;
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`, {
        headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' }
      });
    }

    // 3B. Live 0-Second Store Stock & Price Feed (GET /api/store-live?slug=...)
    if (path === '/api/store-live' && request.method === 'GET') {
      const slug = String(url.searchParams.get('slug') || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!slug) return jsonRes({ error: 'Missing slug' }, 400);
      const sRes = await fetch(`${FS_BASE}/public_stores/${encodeURIComponent(slug)}`);
      if (!sRes.ok) return jsonRes({ error: 'Store not found' }, 404);
      const st = parseFsDoc(await sRes.json());
      if (!st.enabled) return jsonRes({ enabled: false }, 200);
      return new Response(JSON.stringify({
        enabled: true,
        updatedAt: st.updatedAt || 0,
        deliveryFee: Number(st.deliveryFee || 0),
        freeDeliveryOver: Number(st.freeDeliveryOver || 0),
        products: Array.isArray(st.products) ? st.products : []
      }), {
        status: 200,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }

    // 4A. Live Public Order Status Check (GET /api/order-status?orderNo=WEB-XXXXXX)
    if (path === '/api/order-status' && request.method === 'GET') {
      const orderNo = String(url.searchParams.get('orderNo') || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (!orderNo) return jsonRes({ error: 'Missing orderNo' }, 400);
      const stRes = await fetch(`${FS_BASE}/public_order_status/${encodeURIComponent(orderNo)}`);
      if (!stRes.ok) return jsonRes({ error: 'Order not found' }, 404);
      const stDoc = parseFsDoc(await stRes.json());
      return jsonRes(stDoc, 200);
    }

    // 4B. Customer Online Order Request (Stock-Validated -> Shop POS Verification Queue)
    if (path === '/api/order' && request.method === 'POST') {
      try {
        const body = await request.json();
        const slug = String(body.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (!slug || !body.customerName || !body.customerPhone || !Array.isArray(body.items) || !body.items.length) {
          return jsonRes({ error: 'Invalid order details' }, 400);
        }
        const sRes = await fetch(`${FS_BASE}/public_stores/${encodeURIComponent(slug)}`);
        if (!sRes.ok) return jsonRes({ error: 'Store not found' }, 404);
        const store = parseFsDoc(await sRes.json());
        if (!store.enabled || !store.workspaceId) {
          return jsonRes({ error: 'Store is currently offline' }, 403);
        }

        // Server-side catalog stock & price validation against published storefront items
        const catalog = Array.isArray(store.products) ? store.products : [];
        const cleanItems = [];
        for (const reqItem of body.items.slice(0, 50)) {
          const qty = Math.max(1, parseInt(reqItem.qty || '1', 10));
          const catItem = catalog.find(p => p.id === reqItem.id);
          if (catItem) {
            const avail = typeof catItem.stockQty === 'number' ? catItem.stockQty : (catItem.inStock ? 99 : 0);
            if (!catItem.inStock || avail <= 0) {
              return jsonRes({ error: `"${catItem.name}" is currently out of stock.` }, 409);
            }
            if (qty > avail) {
              return jsonRes({ error: `Only ${avail} unit(s) of "${catItem.name}" available in stock.` }, 409);
            }
            cleanItems.push({ id: String(catItem.id), name: String(catItem.name).slice(0, 80), price: Number(catItem.price || 0), qty });
          } else {
            cleanItems.push({ id: String(reqItem.id || ''), name: String(reqItem.name || '').slice(0, 80), price: Number(reqItem.price || 0), qty });
          }
        }

        const calcSubtotal = cleanItems.reduce((s, i) => s + (i.price * i.qty), 0);
        const method = String(body.paymentMethod || 'Cash on Delivery').slice(0, 40);
        const freeOver = Number(store.freeDeliveryOver || 0);
        const calcDel = (method === 'Store Pickup' || (freeOver > 0 && calcSubtotal >= freeOver)) ? 0 : Number(store.deliveryFee || 0);
        const calcTotal = calcSubtotal + calcDel;
        const orderNo = 'WEB-' + String(Date.now()).slice(-6);
        const nowTs = Date.now();

        const fields = {
          orderNo: toFsValue(orderNo),
          slug: toFsValue(slug),
          status: toFsValue('pending'),
          customerName: toFsValue(String(body.customerName).slice(0, 80)),
          customerPhone: toFsValue(String(body.customerPhone).slice(0, 25)),
          customerAddress: toFsValue(String(body.customerAddress || '').slice(0, 200)),
          customerNote: toFsValue(String(body.customerNote || '').slice(0, 160)),
          paymentMethod: toFsValue(method),
          items: toFsValue(cleanItems),
          subtotal: toFsValue(calcSubtotal),
          deliveryFee: toFsValue(calcDel),
          total: toFsValue(calcTotal),
          createdAt: toFsValue(nowTs)
        };

        const wRes = await fetch(`${FS_BASE}/workspaces/${encodeURIComponent(store.workspaceId)}/onlineOrders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields })
        });
        if (!wRes.ok) {
          const errTxt = await wRes.text();
          return jsonRes({ error: 'Order save blocked (Publish Firestore Rules v5.1): ' + errTxt.slice(0, 120) }, 500);
        }

        // Also create live public status doc (NO private customer info) for real-time customer tracking
        const pubFields = {
          orderNo: toFsValue(orderNo),
          slug: toFsValue(slug),
          status: toFsValue('pending'),
          confirmedTotal: toFsValue(calcTotal),
          shopNote: toFsValue('Waiting for shop to verify stock availability.'),
          updatedAt: toFsValue(nowTs)
        };
        ctx.waitUntil(fetch(`${FS_BASE}/public_order_status?documentId=${encodeURIComponent(orderNo)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: pubFields })
        }).catch(() => {}));

        return jsonRes({ ok: true, orderNo, status: 'pending', total: calcTotal }, 200);
      } catch (e) {
        return jsonRes({ error: e.message }, 500);
      }
    }

    // 5. Isolated 1-Shop = 1-Webpage Google SEO SSR Route (/shop/{slug})
    const m = path.match(/^\/shop\/([a-z0-9-]+)$/i);
    if (m) {
      const slug = m[1].toLowerCase();
      const bypassCache = url.searchParams.has('fresh');
      const cache = caches.default;
      const cacheKey = new Request(url.origin + url.pathname, request);
      if (!bypassCache) {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
      }

      const sRes = await fetch(`${FS_BASE}/public_stores/${encodeURIComponent(slug)}`);
      if (!sRes.ok) {
        return new Response('<h2 style="font-family:sans-serif;text-align:center;margin-top:60px;">Store Not Found</h2>', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      const store = parseFsDoc(await sRes.json());
      if (!store.enabled) {
        return new Response('<h2 style="font-family:sans-serif;text-align:center;margin-top:60px;">This Store is Currently Offline</h2>', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }

      const html = renderStoreHTML(store, url.origin + url.pathname);
      const response = new Response(html, {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=5' }
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    // 6. Health Check Status Page + Google Search Console Verification + 1-Click AI Test
    const hasKey = Boolean(String(env.GEMINI_API_KEY || '').trim());
    return new Response(`<!DOCTYPE html><html><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><meta name="google-site-verification" content="${GOOGLE_VERIFY}" /><title>Aurex Cloud v6.2</title></head><body style="font-family:Inter,sans-serif;background:#0b0e14;color:#f3f4f6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;">
      <div style="background:#131822;border:1px solid #f5b94255;border-radius:20px;padding:28px 32px;text-align:center;max-width:440px;width:100%;">
        <div style="font-size:26px;font-weight:900;color:#f5b942;">AUREX CLOUD v6.2</div>
        <p style="color:#94a3b8;font-size:13px;margin:8px 0 18px;">2-in-1 Storefront SEO + Gemini AI Engine Active</p>
        <div style="text-align:left;font-size:12.5px;background:#0b0e14;padding:12px 14px;border-radius:12px;line-height:1.9;">
          <div>🟢 Storefront SSR: <b>/shop/{slug}</b></div>
          <div>🟢 Google Sitemap: <b>/sitemap.xml</b></div>
          <div>🟢 Stock-Checked Orders: <b>/api/order</b></div>
          <div>🟢 Live Order Tracker: <b>/api/order-status</b></div>
          <div>${hasKey ? '🟢' : '🟡'} Gemini AI Proxy: <b>${hasKey ? 'KEY SET (Click Test Below)' : 'Add GEMINI_API_KEY Secret'}</b></div>
        </div>
        <button onclick="testAI()" id="tbtn" style="margin-top:14px;width:100%;padding:11px;border:none;border-radius:12px;background:#f5b942;color:#0b0e14;font-weight:900;cursor:pointer;">🔌 Test Live Gemini AI Connection</button>
        <div id="tout" style="margin-top:10px;font-size:12px;font-family:monospace;color:#94a3b8;"></div>
      </div>
      <script>
        async function testAI(){
          const b=document.getElementById('tbtn'), o=document.getElementById('tout');
          b.disabled=true; b.textContent='Testing Gemini API...'; o.textContent='';
          try{
            const r=await fetch('/api/ai/test'); const d=await r.json();
            o.style.color = d.ok ? '#10b981' : '#ef4444';
            o.textContent = d.ok ? ('✅ LIVE OK! Model: ' + d.model + ' (' + d.latencyMs + 'ms)') : ('❌ ERROR: ' + (d.error || r.status));
          }catch(e){ o.style.color='#ef4444'; o.textContent='❌ ' + e.message; }
          b.disabled=false; b.textContent='🔌 Test Live Gemini AI Connection';
        }
      </script>
    </body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
};
