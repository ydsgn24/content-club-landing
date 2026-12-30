// Run: node --test tests/site-settings.test.mjs
// Tests the admin's settings logic against the real pages, and the Netlify
// function end-to-end against an in-memory fake of the GitHub API (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PAGES, readAll, readSettings, validate, applySettings } from '../netlify/lib/settings-core.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = () => Object.fromEntries(PAGES.map((p) => [p, readFileSync(path.join(ROOT, p), 'utf8')]));

const GOOD = {
  'price-1m': '30', 'price-3m': '80', 'price-6m': '155', 'price-12m': '250',
  'link-1m': 'https://app.zenedu.io/l/p/AAA', 'link-3m': 'https://app.zenedu.io/l/p/BBB',
  'link-6m': 'https://app.zenedu.io/l/p/CCC', 'link-12m': 'https://app.zenedu.io/l/p/DDD',
  'link-dod': 'https://app.zenedu.io/l/EEE', 'link-gift': 'https://t.me/yuvladi_bot?start=XYZ&a=1'
};

// ---------- pure logic ----------

test('every page exposes the same values, all 10 keys found', () => {
  const { settings, mismatched } = readAll(load());
  assert.deepEqual(mismatched, []);
  assert.equal(Object.keys(settings).length, 10);
  assert.equal(settings['price-1m'], '25');
  assert.match(settings['link-gift'], /^https:\/\/t\.me\/yuvladi_bot/);
});

test('apply changes exactly the marked values and nothing else', () => {
  for (const [file, html] of Object.entries(load())) {
    const next = applySettings(html, GOOD);
    const got = readSettings(next);
    for (const [k, v] of Object.entries(got)) assert.equal(v, GOOD[k], `${file} ${k}`);
    // "Тарифы от 25€/мес." follows the 1-month price (meta x3 + JSON-LD)
    assert.equal((next.match(/(?:от|від) 30€\/(?:мес|міс)/g) || []).length, 4, file);
    assert.doesNotMatch(next, /(?:от|від) 25€/);
    // only lines carrying a marker or the "from" price may differ
    const a = html.split('\n'), b = next.split('\n');
    assert.equal(a.length, b.length);
    a.forEach((line, i) => {
      if (line !== b[i]) assert.match(line, /data-setting=|(?:от|від) \d+€/, `${file}:${i + 1}`);
    });
    // & in a URL is written as &amp; inside the attribute and read back as &
    assert.match(next, /start=XYZ&amp;a=1/);
  }
});

test('applying the current values is a no-op', () => {
  const pages = load();
  const { settings } = readAll(pages);
  for (const html of Object.values(pages)) assert.equal(applySettings(html, settings), html);
});

test('validation', () => {
  assert.deepEqual(validate(GOOD).errors, {});
  const bad = validate({
    ...GOOD,
    'price-1m': '-5', 'price-3m': '12.5', 'price-6m': '', 'price-12m': '999999',
    'link-1m': 'http://app.zenedu.io/x', 'link-3m': 'https://evil.example/zenedu.io',
    'link-6m': 'not a url', 'link-12m': 'javascript:alert(1)', 'link-dod': 'https://zenedu.io.evil.com/x'
  }).errors;
  assert.deepEqual(Object.keys(bad).sort(), ['link-12m', 'link-1m', 'link-3m', 'link-6m', 'link-dod',
    'price-12m', 'price-1m', 'price-3m', 'price-6m'].sort());
  // quotes/brackets can't break out of the attribute: URL encodes them
  const v = validate({ ...GOOD, 'link-1m': 'https://app.zenedu.io/l/p/a"><script>' });
  assert.ok(!v.errors['link-1m']);
  assert.doesNotMatch(v.clean['link-1m'], /["<>]/);
  assert.equal(validate({ ...GOOD, 'price-1m': ' 007 ' }).clean['price-1m'], '7');
});

// ---------- the Netlify function against a fake GitHub ----------

function fakeGitHub(files) {
  const state = { head: 'c0', commits: { c0: { tree: 't0', files: { ...files } } }, trees: {}, n: 0, moveOnce: false, calls: [] };
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url); const method = opts.method || 'GET'; state.calls.push(`${method} ${u.pathname}`);
    const body = opts.body ? JSON.parse(opts.body) : null;
    const ok = (data) => new Response(JSON.stringify(data), { status: 200 });
    const p = u.pathname.replace('/repos/o/r', '');
    if (method === 'GET' && p === '/git/ref/heads/main') return ok({ object: { sha: state.head } });
    if (method === 'GET' && p.startsWith('/git/commits/')) return ok({ tree: { sha: state.commits[p.split('/').pop()].tree } });
    if (method === 'GET' && p.startsWith('/contents/')) {
      const f = state.commits[u.searchParams.get('ref')].files[decodeURIComponent(p.slice(10))];
      return f === undefined ? new Response('{}', { status: 404 }) : ok({ encoding: 'base64', content: b64(f) });
    }
    if (method === 'POST' && p === '/git/trees') { const sha = `t${++state.n}`; state.trees[sha] = body; return ok({ sha }); }
    if (method === 'POST' && p === '/git/commits') {
      const parent = state.commits[body.parents[0]];
      const tree = state.trees[body.tree]; const sha = `c${++state.n}`;
      const next = { ...parent.files }; for (const e of tree.tree) next[e.path] = e.content;
      state.commits[sha] = { tree: body.tree, files: next, message: body.message, parent: body.parents[0] };
      return ok({ sha });
    }
    if (method === 'PATCH' && p === '/git/refs/heads/main') {
      if (state.moveOnce) { // someone else pushed between our read and our ref update
        state.moveOnce = false;
        const sha = `c${++state.n}`; state.commits[sha] = { ...state.commits[state.head], parent: state.head }; state.head = sha;
      }
      if (state.commits[body.sha].parent !== state.head) return new Response('{}', { status: 422 });
      state.head = body.sha; return ok({});
    }
    return new Response('{}', { status: 500 });
  };
  return state;
}

process.env.ADMIN_PASSWORD = 'correct horse battery';
process.env.GITHUB_TOKEN = 'x';
process.env.GITHUB_REPO = 'o/r';
const { default: handler } = await import('../netlify/functions/site-settings.mjs');
const call = (method, body, pw = 'correct horse battery') =>
  handler(new Request('https://site/api/site-settings', {
    method, headers: { authorization: `Bearer ${pw}` }, body: body ? JSON.stringify(body) : undefined
  })).then(async (r) => ({ status: r.status, data: await r.json() }));

test('wrong password -> 401, nothing read from GitHub', async () => {
  const gh = fakeGitHub(load());
  const r = await call('GET', null, 'nope');
  assert.equal(r.status, 401);
  assert.equal(gh.calls.length, 0);
});

test('GET returns current values', async () => {
  fakeGitHub(load());
  const r = await call('GET');
  assert.equal(r.status, 200);
  assert.equal(r.data.settings['price-12m'], '240');
});

test('POST invalid -> 422 with per-field errors, no commit', async () => {
  const gh = fakeGitHub(load());
  const { data: { settings } } = await call('GET');
  const r = await call('POST', { before: settings, settings: { ...settings, 'link-1m': 'https://evil.example' } });
  assert.equal(r.status, 422);
  assert.ok(r.data.errors['link-1m']);
  assert.equal(gh.head, 'c0');
});

test('POST valid -> one commit touching all 6 pages', async () => {
  const gh = fakeGitHub(load());
  const { data: { settings } } = await call('GET');
  const r = await call('POST', { before: settings, settings: { ...settings, 'price-1m': '30', 'link-gift': GOOD['link-gift'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.changed.sort(), ['link-gift', 'price-1m']);
  const head = gh.commits[gh.head];
  assert.equal(head.parent, 'c0');
  assert.equal(gh.trees[head.tree].tree.length, 6);
  for (const html of Object.values(head.files)) assert.equal(readSettings(html)['price-1m'], '30');
  assert.match(head.message, /price-1m: 25 → 30/);
});

test('POST with no changes -> no commit', async () => {
  const gh = fakeGitHub(load());
  const { data: { settings } } = await call('GET');
  const r = await call('POST', { before: settings, settings });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.changed, []);
  assert.equal(gh.head, 'c0');
});

test('POST over a value someone else changed -> 409, no commit', async () => {
  const gh = fakeGitHub(load());
  const { data: { settings } } = await call('GET');
  const stale = { ...settings, 'price-3m': '70' }; // editor loaded an older value
  const r = await call('POST', { before: stale, settings: { ...settings, 'price-3m': '90' } });
  assert.equal(r.status, 409);
  assert.deepEqual(r.data.conflicts, ['price-3m']);
  assert.equal(gh.head, 'c0');
});

test('main moved during save -> retried once on the new head', async () => {
  const gh = fakeGitHub(load());
  const { data: { settings } } = await call('GET');
  gh.moveOnce = true;
  const r = await call('POST', { before: settings, settings: { ...settings, 'price-6m': '160' } });
  assert.equal(r.status, 200);
  assert.equal(readSettings(gh.commits[gh.head].files['index.html'])['price-6m'], '160');
});

test('GitHub failure -> 502, never reported as saved', async () => {
  fakeGitHub({}); // contents reads 404
  const r = await call('GET');
  assert.equal(r.status, 502);
});
