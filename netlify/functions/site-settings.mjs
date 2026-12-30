// Admin API for prices and checkout links (used by /admin).
//
//   GET  /api/site-settings            -> current values, read from the pages in GitHub
//   POST /api/site-settings {before, settings}
//        -> validates, writes the new values into all 6 pages in ONE commit;
//           Netlify then redeploys the site from that commit (~1 min).
//
// Auth: "Authorization: Bearer <ADMIN_PASSWORD>". The GitHub token never
// leaves this function. Required environment variables (Netlify → Project
// configuration → Environment variables):
//   ADMIN_PASSWORD  password the client types in /admin (use a long one)
//   GITHUB_TOKEN    fine-grained token: this repo only, Contents read/write
//   GITHUB_REPO     e.g. ydsgn24/content-club-landing
//   GITHUB_BRANCH   optional, default "main"

import { timingSafeEqual, createHash } from 'node:crypto';
import { PAGES, readAll, validate, applySettings, diffKeys } from '../lib/settings-core.mjs';

export const config = { path: '/api/site-settings' };

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Constant-time compare on hashes so length differences don't leak either.
function passwordOk(given, expected) {
  if (!given || !expected) return false;
  const a = createHash('sha256').update(String(given)).digest();
  const b = createHash('sha256').update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function github(env) {
  const base = `https://api.github.com/repos/${env.repo}`;
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${env.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'content-club-admin',
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    // Every read checks its error: a failed read is never treated as "empty".
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${method} ${path} -> ${res.status}`);
    return res.json();
  }

  return {
    async head() {
      const ref = await call('GET', `/git/ref/heads/${env.branch}`);
      const commit = await call('GET', `/git/commits/${ref.object.sha}`);
      return { sha: ref.object.sha, tree: commit.tree.sha };
    },
    async readPages(sha) {
      const pages = {};
      await Promise.all(
        PAGES.map(async (path) => {
          const file = await call('GET', `/contents/${encodeURIComponent(path)}?ref=${sha}`);
          if (file.encoding !== 'base64' || typeof file.content !== 'string') {
            throw new GitHubError(500, `Unexpected content for ${path}`);
          }
          pages[path] = Buffer.from(file.content, 'base64').toString('utf8');
        })
      );
      return pages;
    },
    async commit(head, files, message) {
      const tree = await call('POST', '/git/trees', {
        base_tree: head.tree,
        tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content }))
      });
      const commit = await call('POST', '/git/commits', { message, tree: tree.sha, parents: [head.sha] });
      // force:false -> fails (422) if main moved meanwhile; caller retries.
      await call('PATCH', `/git/refs/heads/${env.branch}`, { sha: commit.sha, force: false });
      return commit.sha;
    }
  };
}

async function save(gh, before, wanted) {
  const head = await gh.head();
  const pages = await gh.readPages(head.sha);
  const { settings: current } = readAll(pages);

  const changed = diffKeys(current, wanted);
  if (!changed.length) return { status: 200, body: { ok: true, changed: [], settings: current } };

  // Concurrent edits: every key being changed must still hold the value the
  // editor saw when the form loaded, otherwise someone else changed it.
  const conflicts = changed.filter((k) => (before?.[k] ?? null) !== (current[k] ?? null));
  if (conflicts.length) {
    return { status: 409, body: { error: 'conflict', conflicts, settings: current } };
  }

  const values = Object.fromEntries(changed.map((k) => [k, wanted[k]]));
  const files = {};
  for (const [path, html] of Object.entries(pages)) {
    const next = applySettings(html, values);
    if (next !== html) files[path] = next;
  }
  const summary = changed.map((k) => `${k}: ${current[k] ?? '—'} → ${wanted[k]}`).join('\n');
  const sha = await gh.commit(head, files, `Admin: update ${changed.join(', ')}\n\n${summary}`);
  return { status: 200, body: { ok: true, changed, commit: sha, settings: { ...current, ...values } } };
}

export default async (req) => {
  const env = {
    password: process.env.ADMIN_PASSWORD,
    token: process.env.GITHUB_TOKEN,
    repo: process.env.GITHUB_REPO,
    branch: process.env.GITHUB_BRANCH || 'main'
  };
  if (!env.password || !env.token || !env.repo) {
    return json(500, { error: 'not_configured' });
  }

  const auth = req.headers.get('authorization') || '';
  if (!passwordOk(auth.replace(/^Bearer\s+/i, ''), env.password)) {
    await sleep(1200); // slows down password guessing
    return json(401, { error: 'unauthorized' });
  }

  const gh = github(env);
  try {
    if (req.method === 'GET') {
      const head = await gh.head();
      const { settings, mismatched } = readAll(await gh.readPages(head.sha));
      return json(200, { settings, mismatched });
    }

    if (req.method === 'POST') {
      let body;
      try {
        body = await req.json();
      } catch {
        return json(400, { error: 'bad_json' });
      }
      const { errors, clean } = validate(body?.settings);
      if (Object.keys(errors).length) return json(422, { error: 'invalid', errors });

      // One retry if main moved between our read and the ref update.
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await save(gh, body.before || {}, clean);
          return json(r.status, r.body);
        } catch (e) {
          if (e instanceof GitHubError && e.status === 422 && attempt === 0) continue;
          throw e;
        }
      }
    }

    return json(405, { error: 'method_not_allowed' });
  } catch (e) {
    console.error(e);
    return json(502, { error: 'github_failed' });
  }
};
