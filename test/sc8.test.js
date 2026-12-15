'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sc8 = require('../src/sc8');
const mcp = require('../src/mcp');
const { createServer } = require('../src/server');

const GOOD = `---
name: release-notes
description: Writes release notes from a changelog. Use when the user asks for release notes or a version announcement.
license: MIT
version: 1.0.0
tags: [writing, changelog]
---

# Release Notes

## Steps

1. Read the changelog the user actually provided and group the changes.
2. Write one plain sentence per change, user-facing first.
3. Verify version numbers, dates and links before reporting done.
`;

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sc8-'));
}

function writeSkill(root, name, text, extra = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
  for (const [rel, content] of Object.entries(extra)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

test('front matter parses scalars, lists, block scalars and body', () => {
  const { data, body, errors } = sc8.parseFrontMatter(
    '---\nname: demo\ndescription: >\n  First line\n  second line\ntags:\n  - alpha\n  - beta\nversion: 2\n---\n\n# Hi\n');
  assert.deepEqual(errors, []);
  assert.equal(data.name, 'demo');
  assert.equal(data.description, 'First line second line');
  assert.deepEqual(data.tags, ['alpha', 'beta']);
  assert.equal(data.version, 2);
  assert.match(body, /# Hi/);
});

test('front matter errors are reported, not guessed', () => {
  assert.match(sc8.parseFrontMatter('# no front matter').errors[0], /missing/);
  assert.match(sc8.parseFrontMatter('---\nname: x\n').errors[0], /not closed/);
  const dup = sc8.parseFrontMatter('---\nname: a\nname: b\n---\nbody');
  assert.ok(dup.errors.some((e) => /duplicate/.test(e)));
});

test('a well-formed skill validates clean with a high score', () => {
  const r = sc8.validateSkill({ folder: 'release-notes', text: GOOD, files: ['SKILL.md'] });
  assert.equal(r.ok, true);
  assert.equal(r.score, 100);
  assert.deepEqual(r.meta.tags, ['writing', 'changelog']);
  assert.equal(r.meta.version, '1.0.0');
});

test('name/folder mismatch and bad name format are errors', () => {
  const mismatch = sc8.validateSkill({ folder: 'other', text: GOOD, files: [] });
  assert.ok(mismatch.issues.some((i) => i.code === 'name-folder-mismatch' && i.level === 'error'));
  const bad = sc8.validateSkill({
    folder: 'Bad_Name',
    text: GOOD.replace('release-notes', 'Bad_Name'),
    files: [],
  });
  assert.ok(bad.issues.some((i) => i.code === 'name-format'));
  assert.equal(bad.ok, false);
});

test('missing description and empty body are errors', () => {
  const r = sc8.validateSkill({ folder: 'x', text: '---\nname: x\n---\n', files: [] });
  assert.ok(r.issues.some((i) => i.code === 'description-missing'));
  assert.ok(r.issues.some((i) => i.code === 'body-empty'));
  assert.ok(r.score <= 50);
});

test('description quality warnings: short, no trigger, first person', () => {
  const text = '---\nname: x\ndescription: I do stuff.\n---\n\n# X\n\n' + 'word '.repeat(40);
  const codes = sc8.validateSkill({ folder: 'x', text, files: [] }).issues.map((i) => i.code);
  assert.ok(codes.includes('description-short'));
  assert.ok(codes.includes('description-no-trigger'));
  assert.ok(codes.includes('description-first-person'));
});

test('referenced files must exist in the folder', () => {
  const text = GOOD + '\nSee [the guide](references/guide.md) and `scripts/run.js`.\n';
  const missing = sc8.validateSkill({ folder: 'release-notes', text, files: ['SKILL.md'] });
  assert.equal(missing.issues.filter((i) => i.code === 'missing-reference').length, 2);
  const present = sc8.validateSkill({
    folder: 'release-notes', text,
    files: ['SKILL.md', 'references/guide.md', 'scripts/run.js'],
  });
  assert.equal(present.ok, true);
  assert.deepEqual(sc8.referencedFiles('see https://example.com/x.md and [a](#anchor)'), []);
});

test('embedded secrets are flagged by type', () => {
  const text = GOOD + '\nkey: sk-abcdefghijklmnopqrstuvwx\n';
  const r = sc8.validateSkill({ folder: 'release-notes', text, files: [] });
  assert.ok(r.issues.some((i) => i.code === 'secret-openai' && i.level === 'error'));
  assert.equal(sc8.findSecrets('nothing here').length, 0);
});

test('scan finds nested skills, scores them, and spots duplicates', () => {
  const root = tmp();
  writeSkill(root, 'release-notes', GOOD);
  writeSkill(path.join(root, 'nested'), 'release-notes', GOOD);
  writeSkill(root, 'broken', '---\nname: broken\n---\n');
  const catalog = sc8.scanCatalog(root);
  assert.equal(catalog.count, 3);
  assert.equal(catalog.valid, 2);
  assert.deepEqual(catalog.duplicates.map((d) => d.name), ['release-notes']);
  assert.ok(catalog.averageScore > 0 && catalog.averageScore < 100);
});

test('scan descends into .curated style folders', () => {
  const root = tmp();
  writeSkill(path.join(root, '.curated'), 'release-notes', GOOD);
  assert.equal(sc8.scanCatalog(root).count, 1);
});

test('search ranks the right skill first and explains matches', () => {
  const root = tmp();
  writeSkill(root, 'release-notes', GOOD);
  writeSkill(root, 'log-triage', `---
name: log-triage
description: Triages server logs to find the first error. Use when the user pastes logs or asks why a service crashed.
tags: [debugging, logs]
---

# Log Triage

## Steps

1. Find the first error in time order and group repeated messages.
2. Separate cause from symptom and quote the exact supporting lines.
3. End with the smallest next check that confirms the cause.
`);
  const catalog = sc8.scanCatalog(root);
  const hits = sc8.searchCatalog(catalog, 'release notes changelog');
  assert.equal(hits[0].name, 'release-notes');
  assert.ok(hits[0].matched.includes('changelog'));
  const rec = sc8.recommendSkills(catalog, 'why did the server crash, here are the logs');
  assert.equal(rec[0].name, 'log-triage');
  assert.match(rec[0].reason, /matches/);
  assert.deepEqual(sc8.searchCatalog(catalog, 'quantum gardening'), []);
});

test('overlap pairs flag near-identical descriptions', () => {
  const skills = [
    { name: 'a-notes', description: 'Writes release notes from a changelog for a new version announcement' },
    { name: 'b-notes', description: 'Writes release notes from a changelog for version announcements' },
    { name: 'c-logs', description: 'Triages server logs and groups repeated errors by count' },
  ];
  const pairs = sc8.overlapPairs(skills);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].a, 'a-notes');
  assert.ok(pairs[0].similarity >= 0.45);
});

test('scaffold produces a skill that validates clean', () => {
  const { name, files } = sc8.scaffoldSkill('Meeting Summary!', '');
  assert.equal(name, 'meeting-summary');
  const r = sc8.validateSkill({ folder: name, text: files['SKILL.md'], files: Object.keys(files) });
  assert.equal(r.ok, true);
  assert.throws(() => sc8.scaffoldSkill('!!!'), /cannot make/);
});

test('writeScaffold creates files and refuses to overwrite', () => {
  const root = tmp();
  const created = sc8.writeScaffold(root, 'demo-skill', 'Does a demo. Use when testing scaffolds end to end.');
  assert.ok(fs.existsSync(path.join(created.path, 'SKILL.md')));
  assert.throws(() => sc8.writeScaffold(root, 'demo-skill'), /already exists/);
});

test('install copies with a manifest and verify detects changes', () => {
  const root = tmp();
  const source = writeSkill(root, 'release-notes', GOOD, { 'references/guide.md': '# guide\n' });
  const target = path.join(root, 'installed');
  const installed = sc8.installSkill(source, target);
  assert.equal(installed.name, 'release-notes');
  assert.ok(fs.existsSync(path.join(installed.path, '.sc8.json')));
  assert.equal(sc8.verifyInstall(installed.path).ok, true);
  assert.throws(() => sc8.installSkill(source, target), /already installed/);
  fs.appendFileSync(path.join(installed.path, 'SKILL.md'), 'tampered\n');
  const after = sc8.verifyInstall(installed.path);
  assert.equal(after.ok, false);
  assert.deepEqual(after.changed, ['SKILL.md']);
  sc8.installSkill(source, target, { force: true });
  assert.equal(sc8.verifyInstall(installed.path).ok, true);
});

test('install refuses an invalid skill unless explicitly allowed', () => {
  const root = tmp();
  const source = writeSkill(root, 'broken', '---\nname: broken\n---\n');
  assert.throws(() => sc8.installSkill(source, path.join(root, 'out')), /refusing to install invalid/);
  const installed = sc8.installSkill(source, path.join(root, 'out'), { allowInvalid: true });
  assert.equal(installed.name, 'broken');
});

test('exports render markdown, html (escaped) and json-safe catalogs', () => {
  const root = tmp();
  writeSkill(root, 'release-notes', GOOD.replace('Writes release notes', 'Writes <b>release</b> notes'));
  const catalog = sc8.scanCatalog(root);
  const md = sc8.exportMarkdown(catalog);
  assert.match(md, /\| `release-notes` \| 100 \|/);
  const html = sc8.exportHtml(catalog);
  assert.match(html, /&lt;b&gt;release&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>release<\/b> notes/);
  assert.equal(JSON.parse(JSON.stringify(catalog)).count, 1);
});

test('bundled examples all validate and demo recommendation works', () => {
  const catalog = sc8.scanCatalog(path.join(__dirname, '..', 'examples', 'skills'));
  assert.equal(catalog.count, 3);
  assert.equal(catalog.valid, 3);
  const rec = sc8.recommendSkills(catalog, 'write release notes from the changelog');
  assert.equal(rec[0].name, 'release-notes');
});

test('slugify and tokenize behave', () => {
  assert.equal(sc8.slugify('Héllo, World! 42'), 'hello-world-42');
  assert.deepEqual(sc8.tokenize('Use the API when reviewing APIs'), ['api', 'reviewing', 'apis']);
});

test('MCP tools list and calls work', () => {
  assert.equal(mcp.TOOLS.length, 5);
  const listed = mcp.handle({ method: 'tools/list' });
  assert.equal(listed.tools[0].name, 'sc8_scan');
  const validated = JSON.parse(mcp.callTool('sc8_validate', { text: GOOD, folder: 'release-notes' }));
  assert.equal(validated.ok, true);
  const scaffold = JSON.parse(mcp.callTool('sc8_scaffold', { name: 'demo-skill' }));
  assert.ok(scaffold.files['SKILL.md'].includes('name: demo-skill'));
  assert.throws(() => mcp.callTool('nope'), /unknown tool/);
});

test('studio server serves the page and APIs', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await (await fetch(base + '/')).text();
    assert.match(page, /SC-8/);
    const examples = await (await fetch(base + '/api/examples')).json();
    assert.equal(examples.count, 3);
    const validated = await (await fetch(base + '/api/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 'release-notes', text: GOOD }),
    })).json();
    assert.equal(validated.ok, true);
    const rec = await (await fetch(base + '/api/recommend', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'triage these server logs' }),
    })).json();
    assert.equal(rec.results[0].name, 'log-triage');
    const missing = await fetch(base + '/nope');
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});
