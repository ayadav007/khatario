#!/usr/bin/env node
/**
 * Blog drafts for the SEO writer job, without putting the API key on the command line.
 *
 * Usage:
 *   node scripts/seo/blog-draft.mjs list
 *   node scripts/seo/blog-draft.mjs check <draft.json>
 *   node scripts/seo/blog-draft.mjs save  <draft.json>
 *
 * <draft.json> holds {title, slug, excerpt, seo_title, meta_description, focus_keyword, category_name,
 * tags, author_name, and content_html or content_file}. content_file is a path to the article HTML,
 * relative to the JSON file. Add "id" to update a draft saved earlier.
 *
 * The key is read here from SEO_AGENT_KEY_FILE (default C:\Users\Abhishek\secrets\seo-agent-key.txt)
 * and never printed. A scheduled run has no one to approve a command that reads a secret, so the
 * writer must use this script instead of curl with $(cat keyfile).
 * `save` only creates or updates drafts (the API refuses published articles). If the API answers
 * 401 or 503, the draft is written to docs/seo/drafts/<slug>.html and .json instead.
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.SEO_SITE_URL || 'https://khatario.com').replace(/\/$/, '');
const KEY_FILE = process.env.SEO_AGENT_KEY_FILE || 'C:\\Users\\Abhishek\\secrets\\seo-agent-key.txt';
const DRAFTS_DIR = path.join(process.cwd(), 'docs', 'seo', 'drafts');
const INTERNAL = /href="(\/(?!\/)[^"]*|https:\/\/khatario\.com[^"]*)"/gi;

const [cmd, file] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readKey() {
  if (!fs.existsSync(KEY_FILE)) fail(`No API key file at ${KEY_FILE}. Set SEO_AGENT_KEY_FILE.`);
  const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
  if (!key) fail(`The API key file ${KEY_FILE} is empty.`);
  return key;
}

function loadDraft(jsonPath) {
  if (!jsonPath) fail('Pass the draft JSON path.');
  const abs = path.resolve(jsonPath);
  const draft = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!draft.content_html && draft.content_file) {
    draft.content_html = fs.readFileSync(path.resolve(path.dirname(abs), draft.content_file), 'utf8');
  }
  delete draft.content_file;
  return draft;
}

/** Problems that would make the article fail the playbook's bar. Empty list means ready. */
function checkDraft(d) {
  const html = String(d.content_html || '');
  const words = html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').split(/\s+/).filter(Boolean).length;
  const internal = [...html.matchAll(INTERNAL)].map((m) => m[1]);
  const problems = [];
  for (const k of ['title', 'slug', 'excerpt', 'seo_title', 'meta_description', 'focus_keyword']) {
    if (!String(d[k] || '').trim()) problems.push(`missing ${k}`);
  }
  if (d.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug)) problems.push('slug must be lowercase letters, numbers and hyphens');
  if (String(d.seo_title || '').length > 60) problems.push(`seo_title is ${d.seo_title.length} chars (max 60)`);
  if (String(d.meta_description || '').length > 155) problems.push(`meta_description is ${d.meta_description.length} chars (max 155)`);
  if (words < 1200 || words > 2000) problems.push(`${words} words (want 1,200 to 2,000)`);
  if (/<h1[\s>]/i.test(html)) problems.push('contains <h1>');
  if (/<script|<style|\sstyle=/i.test(html)) problems.push('contains script, style tag or inline style');
  if (internal.length < 2 || internal.length > 6) problems.push(`${internal.length} internal links (want 2 to 4, plus up to 2 article links)`);
  return { words, internal, problems };
}

async function api(method, body) {
  const res = await fetch(`${BASE}/api/seo-agent/blog`, {
    method,
    headers: { Authorization: `Bearer ${readKey()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON error page
  }
  return { status: res.status, data };
}

function saveLocally(d, reason) {
  fs.mkdirSync(DRAFTS_DIR, { recursive: true });
  const { content_html, ...meta } = d;
  fs.writeFileSync(path.join(DRAFTS_DIR, `${d.slug}.html`), content_html);
  fs.writeFileSync(path.join(DRAFTS_DIR, `${d.slug}.json`), JSON.stringify(meta, null, 2) + '\n');
  console.log(`API ${reason}: saved docs/seo/drafts/${d.slug}.html and .json instead. The owner must set the key on production.`);
}

if (cmd === 'list') {
  const { status, data } = await api('GET');
  if (status !== 200) fail(`GET failed: HTTP ${status} ${data?.error ?? ''}`);
  console.log(`${data.posts.length} articles:`);
  for (const p of data.posts) console.log(`- [${p.status}] ${p.title} | /blog/${p.slug} | kw: ${p.focus_keyword ?? ''}`);
  console.log(`Categories: ${data.categories.map((c) => c.name).join(', ') || 'none'}`);
} else if (cmd === 'check' || cmd === 'save') {
  const draft = loadDraft(file);
  const { words, internal, problems } = checkDraft(draft);
  console.log(`${words} words, internal links: ${internal.join(', ') || 'none'}`);
  if (problems.length) {
    console.log(`Not ready:\n- ${problems.join('\n- ')}`);
    process.exit(cmd === 'save' ? 1 : 0);
  }
  console.log('Checks passed.');
  if (cmd === 'save') {
    const { status, data } = await api('POST', { author_name: 'Khatario Team', ...draft });
    if (status === 401 || status === 503) {
      saveLocally(draft, `answered ${status}`);
    } else if (status !== 200 && status !== 201) {
      fail(`POST failed: HTTP ${status} ${data?.error ?? ''}`);
    } else {
      console.log(`Draft saved: id ${data.post.id}, slug ${data.post.slug}, status ${data.post.status}`);
    }
  }
} else {
  fail('Usage: node scripts/seo/blog-draft.mjs list | check <draft.json> | save <draft.json>');
}
