'use strict';
/*
 * SC-8 core: agent skill catalog manager.
 *
 * A "skill" is a folder containing a SKILL.md file with YAML front matter
 * (name, description, optional license/version/tags) plus Markdown
 * instructions and optional scripts/references. SC-8 scans a tree of such
 * folders, validates each one, builds a searchable catalog, recommends
 * skills for a task, detects overlapping descriptions, scaffolds new
 * skills, installs them with a checksum manifest, and exports the catalog.
 *
 * Zero dependencies. The pure functions (parsing, validation, ranking)
 * run anywhere; filesystem helpers are used by the CLI/server/MCP layers.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION = '1.0.0';
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_DESCRIPTION = 1024;
const STOPWORDS = new Set((
  'a an and or the to of for in on with when use using used this that it is are be as at by from ' +
  'your you i we they he she them us our their its into over under about after before'
).split(' '));

const SECRET_PATTERNS = [
  { code: 'secret-openai', re: /\bsk-[A-Za-z0-9_-]{16,}\b/, label: 'possible API key (sk-...)' },
  { code: 'secret-github', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, label: 'possible GitHub token' },
  { code: 'secret-aws', re: /\bAKIA[0-9A-Z]{16}\b/, label: 'possible AWS access key id' },
  { code: 'secret-private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, label: 'private key block' },
  { code: 'secret-bearer', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/, label: 'possible bearer token' },
];

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/* ------------------------------------------------------------------ */
/* Front matter (small, strict YAML subset)                            */
/* ------------------------------------------------------------------ */

/**
 * Parse the YAML subset used by SKILL.md front matter: flat `key: value`
 * pairs, quoted strings, inline lists `[a, b]`, block lists (`- item`),
 * booleans and numbers. Nested maps are reported, not guessed at.
 */
function parseFrontMatter(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const errors = [];
  if (!src.startsWith('---\n') && src.trim() !== '---') {
    return { data: {}, body: src, errors: ['missing YAML front matter (file must start with ---)'] };
  }
  const end = src.indexOf('\n---', 4);
  if (end === -1) {
    return { data: {}, body: src, errors: ['front matter is not closed with a second --- line'] };
  }
  const raw = src.slice(4, end);
  const body = src.slice(end + 4).replace(/^\n/, '');
  const data = {};
  let listKey = null;
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s+(.*)$/) || line.match(/^-\s+(.*)$/);
    if (item && listKey) {
      data[listKey].push(parseScalar(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kv) {
      errors.push(`front matter line ${i + 2} is not "key: value": ${line.trim().slice(0, 60)}`);
      listKey = null;
      continue;
    }
    const [, key, value] = kv;
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      errors.push(`duplicate front matter key "${key}"`);
    }
    if (value.trim() === '') {
      data[key] = [];
      listKey = key;
    } else if (value.trim().startsWith('[')) {
      const inner = value.trim().replace(/^\[|\]$/g, '');
      data[key] = inner.trim() === '' ? [] : inner.split(',').map((s) => parseScalar(s));
      listKey = null;
    } else if (value.trim() === '>' || value.trim() === '|') {
      const block = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        block.push(lines[++i].trim());
      }
      data[key] = block.join(value.trim() === '>' ? ' ' : '\n');
      listKey = null;
    } else {
      data[key] = parseScalar(value);
      listKey = null;
    }
  }
  for (const key of Object.keys(data)) {
    if (Array.isArray(data[key]) && data[key].length === 0) delete data[key];
  }
  return { data, body, errors };
}

function parseScalar(raw) {
  let v = String(raw).trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (/^-?\d+\.\d+$/.test(v)) return Number(v);
  return v;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

const TRIGGER_HINTS = [
  /\buse (this|when|for|to)\b/i, /\bwhen\b/i, /\bwhenever\b/i, /\btrigger/i,
  /\basks?\b/i, /\brequests?\b/i, /\bfor (creating|building|writing|reviewing|fixing|generating|analys|analyz)/i,
];

function findSecrets(text) {
  const found = [];
  for (const { code, re, label } of SECRET_PATTERNS) {
    if (re.test(String(text || ''))) found.push({ code, label });
  }
  return found;
}

function referencedFiles(body) {
  const refs = new Set();
  const re = /\]\(([^)\s]+)\)|`((?:scripts|references|assets|templates)\/[^`\s]+)`/g;
  let m;
  while ((m = re.exec(String(body || ''))) !== null) {
    const ref = m[1] || m[2];
    if (!ref || /^(https?:|mailto:|#)/i.test(ref)) continue;
    refs.add(ref.replace(/^\.\//, ''));
  }
  return [...refs].sort();
}

/**
 * Validate one skill.
 * input: { folder, text, files } — folder is the directory base name,
 * text is the SKILL.md contents, files is the relative file list.
 * Returns { name, description, meta, score, ok, issues, stats }.
 */
function validateSkill(input = {}) {
  const folder = String(input.folder || '');
  const text = String(input.text || '');
  const files = Array.isArray(input.files) ? input.files : [];
  const issues = [];
  const add = (level, code, message) => issues.push({ level, code, message });

  const { data, body, errors } = parseFrontMatter(text);
  for (const e of errors) add('error', 'front-matter', e);

  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const description = typeof data.description === 'string' ? data.description.trim() : '';

  if (!name) add('error', 'name-missing', 'front matter has no "name"');
  else {
    if (!NAME_RE.test(name)) {
      add('error', 'name-format', `name "${name}" must be lowercase letters, digits and single hyphens`);
    }
    if (name.length > 64) add('error', 'name-length', 'name is longer than 64 characters');
    if (folder && folder !== name) {
      add('error', 'name-folder-mismatch', `name "${name}" does not match folder "${folder}"`);
    }
  }

  if (!description) add('error', 'description-missing', 'front matter has no "description"');
  else {
    if (description.length > MAX_DESCRIPTION) {
      add('error', 'description-length', `description is ${description.length} chars (max ${MAX_DESCRIPTION})`);
    }
    if (description.length < 40) {
      add('warning', 'description-short', 'description is under 40 chars; agents match on it, so say what it does and when to use it');
    }
    if (!TRIGGER_HINTS.some((re) => re.test(description))) {
      add('warning', 'description-no-trigger', 'description never says when to use the skill (try "Use when ...")');
    }
    if (/^(i|we)\b/i.test(description)) {
      add('warning', 'description-first-person', 'write the description in third person; it is read by the agent, not the user');
    }
  }

  const bodyText = body.trim();
  const words = bodyText ? bodyText.split(/\s+/).length : 0;
  if (!bodyText) add('error', 'body-empty', 'SKILL.md has no instructions after the front matter');
  else if (words < 30) add('warning', 'body-thin', `instructions are only ${words} words; add steps, rules and an example`);
  if (words > 4000) {
    add('warning', 'body-long', `instructions are ${words} words; move detail into references/ and link to it`);
  }
  if (bodyText && !/^#{1,3}\s+/m.test(bodyText)) {
    add('warning', 'body-no-headings', 'no Markdown headings; structure helps agents follow the skill');
  }
  if (/\b(TODO|FIXME|XXX)\b/.test(bodyText)) {
    add('warning', 'body-todo', 'instructions still contain TODO/FIXME markers');
  }

  const refs = referencedFiles(bodyText);
  const fileSet = new Set(files.map((f) => String(f).replace(/\\/g, '/')));
  if (files.length) {
    for (const ref of refs) {
      if (!fileSet.has(ref)) add('error', 'missing-reference', `SKILL.md references "${ref}" but it is not in the folder`);
    }
  }

  for (const secret of findSecrets(text)) {
    add('error', secret.code, `SKILL.md contains a ${secret.label}; remove it before publishing`);
  }

  const tags = normalizeTags(data.tags || data.keywords);
  let score = 100;
  for (const issue of issues) score -= issue.level === 'error' ? 25 : 6;
  score = Math.max(0, score);

  return {
    name: name || folder || '(unnamed)',
    folder,
    description,
    meta: {
      license: typeof data.license === 'string' ? data.license : null,
      version: data.version != null ? String(data.version) : null,
      tags,
      author: typeof data.author === 'string' ? data.author : null,
    },
    score,
    ok: !issues.some((i) => i.level === 'error'),
    issues,
    stats: {
      words,
      files: files.length,
      references: refs,
      headings: (bodyText.match(/^#{1,6}\s+/gm) || []).length,
    },
  };
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) return raw.map((t) => slugify(t)).filter(Boolean);
  if (typeof raw === 'string') return raw.split(',').map((t) => slugify(t)).filter(Boolean);
  return [];
}

/* ------------------------------------------------------------------ */
/* Catalog: scan, search, recommend, overlap                           */
/* ------------------------------------------------------------------ */

function listFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

function findSkillDirs(root, depth = 0, out = []) {
  if (depth > 6) return out;
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
    out.push(root);
    return out; // a skill folder owns its subtree
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name.startsWith('.')) {
      if (entry.name !== '.curated' && entry.name !== '.experimental' && entry.name !== '.system') continue;
    }
    findSkillDirs(path.join(root, entry.name), depth + 1, out);
  }
  return out;
}

function readSkill(dir) {
  const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  const files = listFiles(dir);
  const result = validateSkill({ folder: path.basename(dir), text, files });
  let bytes = 0;
  for (const f of files) bytes += fs.statSync(path.join(dir, f)).size;
  return {
    ...result,
    path: dir,
    files,
    bytes,
    hash: sha256(text),
    body: parseFrontMatter(text).body,
  };
}

function scanCatalog(root) {
  const abs = path.resolve(String(root || '.'));
  if (!fs.existsSync(abs)) throw new Error(`catalog path does not exist: ${abs}`);
  const dirs = findSkillDirs(abs);
  const skills = dirs.map(readSkill).sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map();
  for (const skill of skills) {
    if (!byName.has(skill.name)) byName.set(skill.name, []);
    byName.get(skill.name).push(skill.path);
  }
  const duplicates = [...byName.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => ({ name, paths }));
  return {
    root: abs,
    generatedAt: new Date().toISOString(),
    count: skills.length,
    valid: skills.filter((s) => s.ok).length,
    averageScore: skills.length
      ? Math.round(skills.reduce((sum, s) => sum + s.score, 0) / skills.length)
      : 0,
    duplicates,
    overlaps: overlapPairs(skills),
    skills: skills.map(publicSkill),
  };
}

function publicSkill(skill) {
  const { body, ...rest } = skill;
  return { ...rest, bodyWords: skill.stats ? skill.stats.words : 0 };
}

function skillDocument(skill) {
  return [
    skill.name.replace(/-/g, ' '),
    skill.description,
    (skill.meta && skill.meta.tags || []).join(' '),
    skill.body || '',
  ].join('\n');
}

/**
 * Rank skills against a query with BM25 over name/description/tags/body.
 * Name and tag hits are weighted, and every result explains itself.
 */
function rankSkills(skills, query, limit = 10) {
  const terms = [...new Set(tokenize(query))];
  if (!terms.length || !skills.length) return [];
  const docs = skills.map((skill) => {
    const tokens = tokenize(skillDocument(skill));
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { skill, tokens, tf };
  });
  const avgLen = docs.reduce((s, d) => s + d.tokens.length, 0) / docs.length || 1;
  const df = new Map();
  for (const term of terms) df.set(term, docs.filter((d) => d.tf.has(term)).length);

  const k1 = 1.4;
  const b = 0.7;
  const scored = docs.map(({ skill, tokens, tf }) => {
    let score = 0;
    const matched = [];
    for (const term of terms) {
      const freq = tf.get(term) || 0;
      if (!freq) continue;
      matched.push(term);
      const idf = Math.log(1 + (docs.length - df.get(term) + 0.5) / (df.get(term) + 0.5));
      score += idf * (freq * (k1 + 1)) / (freq + k1 * (1 - b + b * tokens.length / avgLen));
      if (skill.name.split('-').includes(term)) score += 2.5;
      if ((skill.meta.tags || []).includes(term)) score += 1.5;
      if (tokenize(skill.description).includes(term)) score += 0.75;
    }
    return { name: skill.name, description: skill.description, path: skill.path || null, score: round2(score), matched };
  });
  return scored
    .filter((r) => r.score > 0)
    .sort((a, b2) => b2.score - a.score || a.name.localeCompare(b2.name))
    .slice(0, limit);
}

function round2(n) { return Math.round(n * 100) / 100; }

function searchCatalog(catalogOrSkills, query, limit) {
  const skills = Array.isArray(catalogOrSkills) ? catalogOrSkills : catalogOrSkills.skills;
  return rankSkills(skills, query, limit);
}

/** Recommend skills for a task sentence, with a plain-language reason. */
function recommendSkills(catalogOrSkills, task, limit = 5) {
  return searchCatalog(catalogOrSkills, task, limit).map((r) => ({
    ...r,
    reason: r.matched.length
      ? `matches ${r.matched.map((t) => `"${t}"`).join(', ')} in its name, description or instructions`
      : 'weak match',
  }));
}

/** Pairs whose descriptions overlap enough that an agent may pick either. */
function overlapPairs(skills, threshold = 0.45) {
  const sets = skills.map((s) => new Set(tokenize(`${s.name} ${s.description}`)));
  const pairs = [];
  for (let i = 0; i < skills.length; i++) {
    for (let j = i + 1; j < skills.length; j++) {
      const a = sets[i];
      const bSet = sets[j];
      if (!a.size || !bSet.size) continue;
      const shared = [...a].filter((t) => bSet.has(t));
      const similarity = shared.length / new Set([...a, ...bSet]).size;
      if (similarity >= threshold) {
        pairs.push({
          a: skills[i].name,
          b: skills[j].name,
          similarity: round2(similarity),
          shared: shared.sort(),
        });
      }
    }
  }
  return pairs.sort((x, y) => y.similarity - x.similarity);
}

/* ------------------------------------------------------------------ */
/* Scaffold, install, verify                                           */
/* ------------------------------------------------------------------ */

function scaffoldSkill(name, description) {
  const slug = slugify(name);
  if (!slug || !NAME_RE.test(slug)) throw new Error(`cannot make a skill name from "${name}"`);
  const desc = String(description || '').trim() ||
    `Does one job well. Use when the user asks for ${slug.replace(/-/g, ' ')}.`;
  const skillMd = [
    '---',
    `name: ${slug}`,
    `description: ${desc}`,
    'license: MIT',
    'version: 1.0.0',
    'tags: []',
    '---',
    '',
    `# ${titleCase(slug)}`,
    '',
    '## When to use',
    '',
    `Use this skill when the request is about ${slug.replace(/-/g, ' ')}.`,
    'Do not use it for unrelated tasks; pick a more specific skill instead.',
    '',
    '## Steps',
    '',
    '1. Read the request and confirm the inputs you actually have.',
    '2. Do the work in small, checkable steps.',
    '3. Verify the result before reporting it as done.',
    '',
    '## Rules',
    '',
    '- Never invent data, links, or results.',
    '- State plainly what was not checked.',
    '',
    '## Example',
    '',
    'Input: a short example request.',
    'Output: the finished result, with how it was verified.',
    '',
  ].join('\n');
  return {
    name: slug,
    files: {
      'SKILL.md': skillMd,
      'references/notes.md': `# Notes for ${slug}\n\nLong reference material lives here so SKILL.md stays short.\n`,
    },
  };
}

function titleCase(slug) {
  return slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function writeScaffold(dir, name, description) {
  const { name: slug, files } = scaffoldSkill(name, description);
  const target = path.join(path.resolve(dir), slug);
  if (fs.existsSync(target)) throw new Error(`already exists: ${target}`);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(target, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return { name: slug, path: target, files: Object.keys(files) };
}

/**
 * Install a skill folder into a target root (e.g. an agent's skills dir).
 * Copies files, writes a .sc8.json checksum manifest, and refuses to
 * overwrite an existing install unless force is set. Nothing is executed.
 */
function installSkill(sourceDir, targetRoot, options = {}) {
  const source = path.resolve(sourceDir);
  const skill = readSkill(source);
  if (!skill.ok && !options.allowInvalid) {
    const errors = skill.issues.filter((i) => i.level === 'error').map((i) => i.message);
    throw new Error(`refusing to install invalid skill "${skill.name}": ${errors.join('; ')}`);
  }
  const dest = path.join(path.resolve(targetRoot), skill.name);
  if (fs.existsSync(dest) && !options.force) {
    throw new Error(`already installed: ${dest} (pass force to replace it)`);
  }
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  const manifest = { name: skill.name, version: skill.meta.version, installedAt: new Date().toISOString(), files: {} };
  for (const rel of skill.files) {
    if (rel === '.sc8.json') continue;
    const from = path.join(source, rel);
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const data = fs.readFileSync(from);
    fs.writeFileSync(to, data);
    manifest.files[rel] = sha256(data);
  }
  fs.writeFileSync(path.join(dest, '.sc8.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { name: skill.name, path: dest, files: Object.keys(manifest.files) };
}

function verifyInstall(dir) {
  const abs = path.resolve(dir);
  const manifestPath = path.join(abs, '.sc8.json');
  if (!fs.existsSync(manifestPath)) throw new Error(`no .sc8.json manifest in ${abs}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const missing = [];
  const changed = [];
  for (const [rel, hash] of Object.entries(manifest.files || {})) {
    const full = path.join(abs, rel);
    if (!fs.existsSync(full)) missing.push(rel);
    else if (sha256(fs.readFileSync(full)) !== hash) changed.push(rel);
  }
  const extra = listFiles(abs).filter((f) => f !== '.sc8.json' && !(f in (manifest.files || {})));
  return { name: manifest.name, ok: !missing.length && !changed.length, missing, changed, extra };
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

function exportMarkdown(catalog) {
  const lines = [
    '# Skill catalog',
    '',
    `${catalog.count} skill(s), ${catalog.valid} valid, average score ${catalog.averageScore}/100.`,
    '',
    '| Skill | Score | Description | Tags |',
    '|---|---:|---|---|',
  ];
  for (const s of catalog.skills) {
    lines.push(`| \`${s.name}\` | ${s.score} | ${String(s.description).replace(/\|/g, '\\|')} | ${(s.meta.tags || []).join(', ')} |`);
  }
  if (catalog.duplicates.length) {
    lines.push('', '## Duplicate names', '');
    for (const d of catalog.duplicates) lines.push(`- \`${d.name}\`: ${d.paths.join(', ')}`);
  }
  if (catalog.overlaps.length) {
    lines.push('', '## Overlapping descriptions', '');
    for (const o of catalog.overlaps) {
      lines.push(`- \`${o.a}\` / \`${o.b}\` (${o.similarity}) share: ${o.shared.join(', ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

function exportHtml(catalog) {
  const cards = catalog.skills.map((s) => [
    '<article>',
    `<h2>${escapeHtml(s.name)} <span>${s.score}/100</span></h2>`,
    `<p>${escapeHtml(s.description)}</p>`,
    `<p class="meta">${escapeHtml((s.meta.tags || []).join(', '))}${s.meta.version ? ` · v${escapeHtml(s.meta.version)}` : ''}</p>`,
    s.issues.length
      ? `<ul>${s.issues.map((i) => `<li><b>${escapeHtml(i.level)}</b> ${escapeHtml(i.message)}</li>`).join('')}</ul>`
      : '<p class="ok">No issues.</p>',
    '</article>',
  ].join('')).join('\n');
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Skill catalog</title>',
    '<style>body{font:16px/1.55 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem}',
    'article{border:1px solid #ddd;border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}',
    'h2 span{color:#666;font-size:.8em}.meta{color:#666}.ok{color:#137333}</style></head><body>',
    `<h1>Skill catalog</h1><p>${catalog.count} skill(s), ${catalog.valid} valid, average score ${catalog.averageScore}/100.</p>`,
    cards,
    '</body></html>',
  ].join('\n') + '\n';
}

module.exports = {
  VERSION,
  MAX_DESCRIPTION,
  slugify,
  tokenize,
  escapeHtml,
  sha256,
  parseFrontMatter,
  validateSkill,
  findSecrets,
  referencedFiles,
  listFiles,
  findSkillDirs,
  readSkill,
  scanCatalog,
  rankSkills,
  searchCatalog,
  recommendSkills,
  overlapPairs,
  scaffoldSkill,
  writeScaffold,
  installSkill,
  verifyInstall,
  exportMarkdown,
  exportHtml,
};
