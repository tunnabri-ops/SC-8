'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const sc8 = require('./sc8');

const ROOT = path.join(__dirname, '..');

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) reject(new Error('body over 2 MB'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/**
 * Local studio server. Binds 127.0.0.1 only. Scanning reads SKILL.md
 * files from a path the user types; skill scripts are never executed.
 */
function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        return send(res, 200, 'text/html; charset=utf-8',
          fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'));
      }
      if (req.method === 'GET' && url.pathname === '/api/examples') {
        const catalog = sc8.scanCatalog(path.join(ROOT, 'examples', 'skills'));
        return send(res, 200, 'application/json', JSON.stringify(catalog));
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        const payload = JSON.parse(await readBody(req) || '{}');
        if (url.pathname === '/api/scan') {
          return send(res, 200, 'application/json',
            JSON.stringify(sc8.scanCatalog(payload.path || '.')));
        }
        if (url.pathname === '/api/validate') {
          return send(res, 200, 'application/json', JSON.stringify(sc8.validateSkill({
            folder: payload.folder || '',
            text: payload.text || '',
            files: Array.isArray(payload.files) ? payload.files : [],
          })));
        }
        if (url.pathname === '/api/recommend') {
          const catalog = sc8.scanCatalog(payload.path || path.join(ROOT, 'examples', 'skills'));
          return send(res, 200, 'application/json', JSON.stringify({
            results: sc8.recommendSkills(catalog, payload.task || ''),
          }));
        }
        if (url.pathname === '/api/scaffold') {
          return send(res, 200, 'application/json',
            JSON.stringify(sc8.scaffoldSkill(payload.name || '', payload.description || '')));
        }
      }
      return send(res, 404, 'text/plain', 'not found');
    } catch (err) {
      return send(res, 400, 'application/json', JSON.stringify({ error: err.message }));
    }
  });
}

function startServer(port = 4188) {
  const server = createServer();
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (require.main === module) {
  startServer(Number(process.env.PORT || 4188)).then((server) => {
    console.log(`SC-8 studio: http://127.0.0.1:${server.address().port}/`);
  });
}

module.exports = { createServer, startServer };
