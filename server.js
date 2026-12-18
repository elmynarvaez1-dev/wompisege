'use strict';

/*
 * Arranque local: lee .env, sirve index.html y settings.html,
 * y atiende la API con lib/app.js. En Vercel cada endpoint corre
 * como su propia función dentro de api/.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // sin .env: se usan variables de entorno o valores por defecto
  }
}

loadEnvFile();

const { handler, getSettings, isReady, apiBase, publicKeyHint } = require('./lib/app');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);

const PAGES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/settings': 'settings.html',
  '/settings.html': 'settings.html',
};

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  const method = req.method || 'GET';

  if (method === 'GET' && PAGES[pathname]) {
    try {
      const html = fs.readFileSync(path.join(__dirname, PAGES[pathname]));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(html),
      });
      return res.end(html);
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Error interno del servidor.');
    }
  }

  if (method === 'GET' && pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  return handler(req, res);
});

server.listen(PORT, HOST, async () => {
  const settings = await getSettings();
  console.log(`Wompi checkout en http://${HOST}:${PORT}`);
  console.log(`  Ambiente: ${settings.env} · ${apiBase(settings)}`);
  console.log(`  Llaves: ${isReady(settings) ? `listas (${publicKeyHint(settings)})` : 'faltan (configuralas en /settings)'}`);
  if ((process.env.SETTINGS_PASSWORD || 'wompi2026') === 'wompi2026') {
    console.log('  Ajustes: contraseña por defecto wompi2026 (cambiala en .env → SETTINGS_PASSWORD)');
  }
});
