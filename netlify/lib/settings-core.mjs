// Pure logic for the site-settings admin: which values are editable, how
// they are validated, read from and written into the static HTML pages.
// No I/O here — the Netlify function (netlify/functions/site-settings.mjs)
// does the GitHub reads/writes, so this file can be tested on its own.

export const PAGES = [
  'index.html',
  'index-ua.html',
  'index-a.html',
  'index-b.html',
  'index-ua-a.html',
  'index-ua-b.html'
];

// Every editable value is marked in the HTML with data-setting="<key>".
export const PRICE_KEYS = ['price-1m', 'price-3m', 'price-6m', 'price-12m'];
export const LINK_KEYS = ['link-1m', 'link-3m', 'link-6m', 'link-12m', 'link-dod', 'link-gift'];
export const KEYS = [...PRICE_KEYS, ...LINK_KEYS];

// Checkout / bot hosts the links may point to (subdomains allowed).
const LINK_HOSTS = ['zenedu.io', 't.me', 'wayforpay.com'];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function priceRe(key) {
  return new RegExp(`(<span [^>]*data-setting="${escapeRe(key)}"[^>]*>)([^<]*)(</span>)`, 'g');
}

function linkRe(key) {
  return new RegExp(`(data-setting="${escapeRe(key)}" (?:data-checkout-url|href)=")([^"]*)(")`, 'g');
}

// "Тарифы от 25€/мес." / "Тарифи від 25€/міс." in meta descriptions + JSON-LD
// always mirrors the 1-month price.
const FROM_PRICE_RE = /((?:от|від) )(\d+)(€\/(?:мес|міс))/g;

function decodeAttr(s) {
  return s.replace(/&amp;/g, '&');
}

function encodeAttr(s) {
  return s.replace(/&/g, '&amp;');
}

// Values found in one page. A key missing from a page (e.g. link-dod only
// exists on the A/B pages) is simply absent from the result.
export function readSettings(html) {
  const out = {};
  for (const key of PRICE_KEYS) {
    const m = priceRe(key).exec(html);
    if (m) out[key] = m[2].trim();
  }
  for (const key of LINK_KEYS) {
    const m = linkRe(key).exec(html);
    if (m) out[key] = decodeAttr(m[2]);
  }
  return out;
}

// Merge the values of all pages into one object, and list keys whose value
// differs between pages (should never happen; reported, then overwritten).
export function readAll(pagesHtml) {
  const settings = {};
  const mismatched = new Set();
  for (const html of Object.values(pagesHtml)) {
    for (const [k, v] of Object.entries(readSettings(html))) {
      if (k in settings && settings[k] !== v) mismatched.add(k);
      if (!(k in settings)) settings[k] = v;
    }
  }
  return { settings, mismatched: [...mismatched] };
}

export function validate(input) {
  const errors = {};
  const clean = {};
  if (!input || typeof input !== 'object') return { errors: { _: 'Нет данных' }, clean };

  for (const key of PRICE_KEYS) {
    const raw = String(input[key] ?? '').trim();
    if (!/^\d{1,5}$/.test(raw) || Number(raw) <= 0) {
      errors[key] = 'Цена — целое число больше нуля';
    } else {
      clean[key] = String(Number(raw));
    }
  }

  for (const key of LINK_KEYS) {
    const raw = String(input[key] ?? '').trim();
    let url;
    try {
      url = new URL(raw);
    } catch {
      errors[key] = 'Это не ссылка';
      continue;
    }
    const host = url.hostname.toLowerCase();
    const allowed = LINK_HOSTS.some((h) => host === h || host.endsWith('.' + h));
    if (url.protocol !== 'https:') errors[key] = 'Ссылка должна начинаться с https://';
    else if (!allowed) errors[key] = 'Разрешены ссылки только на zenedu.io, t.me или wayforpay.com';
    else if (url.href.length > 600 || /["<>\s]/.test(url.href)) errors[key] = 'Ссылка слишком длинная или с недопустимыми символами';
    else clean[key] = url.href;
  }

  return { errors, clean };
}

// Write validated values into one page. Returns the new HTML (unchanged
// text if nothing applied).
export function applySettings(html, values) {
  let out = html;
  for (const key of PRICE_KEYS) {
    if (!(key in values)) continue;
    out = out.replace(priceRe(key), (_, a, _old, c) => a + values[key] + c);
  }
  if ('price-1m' in values) {
    out = out.replace(FROM_PRICE_RE, (_, a, _old, c) => a + values['price-1m'] + c);
  }
  for (const key of LINK_KEYS) {
    if (!(key in values)) continue;
    out = out.replace(linkRe(key), (_, a, _old, c) => a + encodeAttr(values[key]) + c);
  }
  return out;
}

// Keys whose value differs between two settings objects.
export function diffKeys(a, b) {
  return KEYS.filter((k) => (a[k] ?? null) !== (b[k] ?? null));
}
