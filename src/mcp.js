#!/usr/bin/env node
'use strict';
/* Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited). Zero dependencies. */
const readline = require('readline');
const sc8 = require('./sc8');

const TOOLS = [
  {
    name: 'sc8_scan',
    description: 'Scan a folder tree for agent skills (folders with SKILL.md) and return the catalog: scores, issues, duplicate names and overlapping descriptions.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'sc8_validate',
    description: 'Validate one SKILL.md text: front matter, name/folder match, description quality, referenced files, embedded secrets. Returns a 0-100 score and issues.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        folder: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
      },
      required: ['text'],
    },
  },
  {
    name: 'sc8_recommend',
    description: 'Recommend which skill in a catalog folder should handle a task sentence, ranked with matched terms and reasons.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, task: { type: 'string' } },
      required: ['path', 'task'],
    },
  },
  {
    name: 'sc8_scaffold',
    description: 'Generate a new skill folder (SKILL.md plus references/notes.md) as file contents, ready to write.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, description: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'sc8_export',
    description: 'Export a skill catalog folder as a Markdown table, standalone HTML page, or JSON.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, format: { type: 'string', enum: ['md', 'html', 'json'] } },
      required: ['path'],
    },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'sc8_scan':
      return JSON.stringify(sc8.scanCatalog(args.path || '.'), null, 2);
    case 'sc8_validate':
      return JSON.stringify(sc8.validateSkill({
        folder: args.folder || '', text: args.text || '', files: args.files || [],
      }), null, 2);
    case 'sc8_recommend': {
      const catalog = sc8.scanCatalog(args.path || '.');
      return JSON.stringify(sc8.recommendSkills(catalog, args.task || ''), null, 2);
    }
    case 'sc8_scaffold':
      return JSON.stringify(sc8.scaffoldSkill(args.name || '', args.description || ''), null, 2);
    case 'sc8_export': {
      const catalog = sc8.scanCatalog(args.path || '.');
      if (args.format === 'html') return sc8.exportHtml(catalog);
      if (args.format === 'json') return JSON.stringify(catalog, null, 2);
      return sc8.exportMarkdown(catalog);
    }
    default:
      throw new Error(`unknown tool "${name}"`);
  }
}

function handle(msg) {
  if (msg.method === 'initialize') {
    return {
      protocolVersion: msg.params && msg.params.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'sc8', version: sc8.VERSION },
    };
  }
  if (msg.method === 'tools/list') return { tools: TOOLS };
  if (msg.method === 'tools/call') {
    try {
      return { content: [{ type: 'text', text: callTool(msg.params.name, msg.params.arguments || {}) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: 'error: ' + err.message }], isError: true };
    }
  }
  if (msg.method === 'ping') return {};
  throw new Error(`unknown method "${msg.method}"`);
}

function run() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined) return; // notification
    try {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: handle(msg) }) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: msg.id,
        error: { code: -32601, message: err.message },
      }) + '\n');
    }
  });
}

if (require.main === module) run();

module.exports = { TOOLS, callTool, handle, run };
