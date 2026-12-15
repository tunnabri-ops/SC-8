#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const sc8 = require('./sc8');

const HELP = `SC-8 ${sc8.VERSION} — agent skill catalog manager

Usage:
  sc8 scan <dir> [--json]              Catalog every SKILL.md under a folder
  sc8 validate <skill-dir|SKILL.md>    Score one skill (exit 1 on errors)
  sc8 search <dir> "<query>"           Rank skills for a query
  sc8 recommend <dir> "<task>"         Which skill should handle this task?
  sc8 init <name> [dir] [--desc "..."] Scaffold a new skill folder
  sc8 install <skill-dir> <target> [--force]
                                       Copy a skill in, with checksum manifest
  sc8 verify <installed-dir>           Check an install against its manifest
  sc8 export <dir> [--format md|html|json] [--out file]
  sc8 demo                             Scan the bundled examples and recommend
  sc8 serve [--port 4188]              Local web studio (127.0.0.1 only)
  sc8 mcp                              MCP stdio server for coding agents

A skill is a folder with a SKILL.md: YAML front matter (name, description)
plus Markdown instructions. SC-8 never executes skill scripts.`;

function flag(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
}

function printCatalog(catalog) {
  console.log(`${catalog.count} skill(s) under ${catalog.root} — ${catalog.valid} valid, average score ${catalog.averageScore}/100`);
  for (const s of catalog.skills) {
    const mark = s.ok ? 'ok  ' : 'FAIL';
    console.log(`  [${mark}] ${s.name} (${s.score}/100) — ${s.description || '(no description)'}`);
    for (const issue of s.issues) console.log(`         ${issue.level}: ${issue.message}`);
  }
  for (const d of catalog.duplicates) console.log(`  duplicate name "${d.name}": ${d.paths.join(', ')}`);
  for (const o of catalog.overlaps) {
    console.log(`  overlap ${o.a} / ${o.b} (${o.similarity}) share: ${o.shared.join(', ')}`);
  }
}

function main(argv) {
  const [command, ...args] = argv;
  const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--desc' && args[i - 1] !== '--format' && args[i - 1] !== '--out' && args[i - 1] !== '--port');
  switch (command) {
    case 'scan': {
      const catalog = sc8.scanCatalog(positional[0] || '.');
      if (args.includes('--json')) console.log(JSON.stringify(catalog, null, 2));
      else printCatalog(catalog);
      return catalog.valid === catalog.count ? 0 : 1;
    }
    case 'validate': {
      const target = positional[0];
      if (!target) throw new Error('validate needs a skill folder or SKILL.md path');
      let result;
      if (fs.statSync(target).isDirectory()) result = sc8.readSkill(path.resolve(target));
      else {
        result = sc8.validateSkill({
          folder: path.basename(path.dirname(path.resolve(target))),
          text: fs.readFileSync(target, 'utf8'),
          files: [],
        });
      }
      console.log(`${result.name}: ${result.score}/100 ${result.ok ? '(valid)' : '(invalid)'}`);
      for (const issue of result.issues) console.log(`  ${issue.level}: ${issue.message}`);
      if (!result.issues.length) console.log('  no issues');
      return result.ok ? 0 : 1;
    }
    case 'search':
    case 'recommend': {
      const [dir, ...rest] = positional;
      const query = rest.join(' ');
      if (!dir || !query) throw new Error(`${command} needs a catalog folder and a quoted query`);
      const catalog = sc8.scanCatalog(dir);
      const results = command === 'search'
        ? sc8.searchCatalog(catalog, query)
        : sc8.recommendSkills(catalog, query);
      if (!results.length) { console.log('No skill matches. Consider scaffolding one: sc8 init <name>'); return 0; }
      for (const r of results) {
        console.log(`${r.score.toFixed(2)}  ${r.name} — ${r.description}`);
        if (r.reason) console.log(`       ${r.reason}`);
      }
      return 0;
    }
    case 'init': {
      const name = positional[0];
      if (!name) throw new Error('init needs a skill name, e.g. sc8 init release-notes');
      const created = sc8.writeScaffold(positional[1] || '.', name, flag(args, '--desc'));
      console.log(`Created ${created.path}`);
      for (const f of created.files) console.log(`  ${f}`);
      console.log(`Next: edit SKILL.md, then run: sc8 validate ${created.path}`);
      return 0;
    }
    case 'install': {
      const [source, target] = positional;
      if (!source || !target) throw new Error('install needs <skill-dir> and <target-root>');
      const installed = sc8.installSkill(source, target, { force: args.includes('--force') });
      console.log(`Installed ${installed.name} -> ${installed.path} (${installed.files.length} files, checksum manifest written)`);
      return 0;
    }
    case 'verify': {
      if (!positional[0]) throw new Error('verify needs an installed skill folder');
      const result = sc8.verifyInstall(positional[0]);
      console.log(`${result.name}: ${result.ok ? 'intact' : 'CHANGED'}`);
      for (const f of result.missing) console.log(`  missing: ${f}`);
      for (const f of result.changed) console.log(`  changed: ${f}`);
      for (const f of result.extra) console.log(`  extra (not in manifest): ${f}`);
      return result.ok ? 0 : 1;
    }
    case 'export': {
      const catalog = sc8.scanCatalog(positional[0] || '.');
      const format = flag(args, '--format') || 'md';
      const body = format === 'html' ? sc8.exportHtml(catalog)
        : format === 'json' ? JSON.stringify(catalog, null, 2) + '\n'
        : sc8.exportMarkdown(catalog);
      const out = flag(args, '--out');
      if (out) { fs.writeFileSync(out, body); console.log(`Wrote ${out}`); }
      else process.stdout.write(body);
      return 0;
    }
    case 'demo': {
      const examples = path.join(__dirname, '..', 'examples', 'skills');
      const catalog = sc8.scanCatalog(examples);
      printCatalog(catalog);
      console.log('\nTask: "write release notes from the changelog for the new version"');
      for (const r of sc8.recommendSkills(catalog, 'write release notes from the changelog for the new version')) {
        console.log(`  ${r.score.toFixed(2)}  ${r.name} — ${r.reason}`);
      }
      return 0;
    }
    case 'serve': {
      const { startServer } = require('./server');
      const port = Number(flag(args, '--port') || process.env.PORT || 4188);
      startServer(port).then((server) => {
        console.log(`SC-8 studio: http://127.0.0.1:${server.address().port}/`);
      });
      return 0;
    }
    case 'mcp': {
      require('./mcp').run();
      return 0;
    }
    case '--help':
    case '-h':
    case 'help':
    case undefined:
      console.log(HELP);
      return 0;
    default:
      console.error(`unknown command "${command}"\n\n${HELP}`);
      return 2;
  }
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { main, HELP };
