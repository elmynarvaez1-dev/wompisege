'use strict';

/*
 * Lógica compartida del Wompi checkout (sirve en local y en Vercel).
 * Local: server.js la levanta con http.createServer.
 * Vercel: api/index.js la exporta como función serverless.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const COOKIE_NAME = 'wompi_settings_session';
const KV_KEY = 'wompi:settings';
const IS_VERCEL = Boolean(process.env.VERCEL);

/* ------------------------------------------------ configuración */

function normalize(raw) {
  return {
    env: raw && raw.env === 'production' ? 'production' : 'sandbox',
    publicKey: String((raw && raw.publicKey) || ''),
    privateKey: String((raw && raw.privateKey) || ''),
    integritySecret: String((raw && raw.integritySecret) || ''),
    eventsSecret: String((raw && raw.eventsSecret) || ''),
  };
}

function fromEnv() {
  return normalize({
    env: process.env.WOMPI_ENV,
    publicKey: process.env.WOMPI_PUBLIC_KEY,
    privateKey: process.env.WOMPI_PRIVATE_KEY,
    integritySecret: process.env.WOMPI_INTEGRITY_SECRET,
    eventsSecret: process.env.WOMPI_EVENTS_SECRET,
  });
}

// Vercel KV / Upstash Redis (opcional). Si existe, los ajustes persisten en la nube.
function kvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

let fileCache = null;

async function getSettings() {
  const store = kvConfig();
  if (store) {
    try {
      const response = await fetch(`${store.url}/get/${encodeURIComponent(KV_KEY)}`, {
        headers: { Authorization: `Bearer ${store.token}` },
      });
      const json = await response.json();
      if (json && typeof json.result === 'string') return normalize(JSON.parse(json.result));
    } catch {
      // si KV falla, seguimos con variables de entorno
    }
    return fromEnv();
  }

  if (IS_VERCEL) return fromEnv();

  if (fileCache) return fileCache;
  try {
    fileCache = normalize(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
  } catch {
    fileCache = fromEnv();
  }
  return fileCache;
}

async function persistSettings(next) {
  const store = kvConfig();
  if (store) {
    const response = await fetch(`${store.url}/set/${encodeURIComponent(KV_KEY)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    });
    if (!response.ok) throw new Error('No se pudo guardar en Vercel KV.');
    return;
  }

  if (IS_VERCEL) {
    throw new Error('En Vercel las llaves se configuran en Environment Variables (WOMPI_*) o conectando Vercel KV.');
  }

  fileCache = next;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

async function deletePersisted() {
  const store = kvConfig();
  if (store) {
    const response = await fetch(`${store.url}/del/${encodeURIComponent(KV_KEY)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${store.token}` },
    });
    if (!response.ok) throw new Error('No se pudo borrar en Vercel KV.');
    return;
  }

  if (IS_VERCEL) {
    throw new Error('En Vercel las llaves se configuran en Environment Variables (WOMPI_*) o conectando Vercel KV.');
  }

  fileCache = normalize({ env: 'sandbox' });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, `${JSON.stringify(fileCache, null, 2)}\n`, { mode: 0o600 });
}

function apiBase(settings) {
  return settings.env === 'production'
    ? 'https://production.wompi.co/v1'
    : 'https://sandbox.wompi.co/v1';
}

function isReady(settings) {
  return Boolean(settings.publicKey && settings.privateKey && settings.integritySecret);
}

function publicKeyHint(settings) {
  if (!settings.publicKey) return null;
  return `${settings.publicKey.slice(0, 8)}…${settings.publicKey.slice(-4)}`;
}

function publicConfig(settings) {
  return {
    env: settings.env,
    base: apiBase(settings),
    ready: isReady(settings),
    publicKeyHint: publicKeyHint(settings),
  };
}

/* ------------------------------------------------ sesión de ajustes (sin estado) */

function settingsPassword() {
  return process.env.SETTINGS_PASSWORD || 'wompi2026';
}

function sessionTtlMs() {
  const hours = Number(process.env.SESSION_HOURS || 8);
  return (Number.isFinite(hours) && hours > 0 ? hours : 8) * 3600 * 1000;
}

function sessionSecret() {
  return process.env.SESSION_SECRET
    || crypto.createHash('sha256').update(`wompi-settings:${settingsPassword()}`).digest('hex');
}

function signSession(expiresAt) {
  const signature = crypto.createHmac('sha256', sessionSecret()).update(String(expiresAt)).digest('hex');
  return `${expiresAt}.${signature}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot === -1) return false;
  const expiresAt = Number(token.slice(0, dot));
  const signature = token.slice(dot + 1);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const expected = crypto.createHmac('sha256', sessionSecret()).update(String(expiresAt)).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
  }
  return out;
}

function isAuthed(req) {
  return verifySession(parseCookies(req)[COOKIE_NAME]);
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function cookieHeader(req, value, maxAgeSeconds) {
  const parts = [`${COOKIE_NAME}=${value}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSeconds}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* ------------------------------------------------ utilidades HTTP */

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

async function readJson(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    try {
      const parsed = JSON.parse(text || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      throw new Error('JSON inválido.');
    }
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Cuerpo demasiado grande.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------ API: pago */

async function handlePay(req, res, settings) {
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount < 150000) {
    return sendJson(res, 400, { error: 'El monto mínimo es $1.500 COP (150000 centavos)' });
  }
  if (!Number.isInteger(amount)) {
    return sendJson(res, 400, { error: 'El monto debe estar en centavos (número entero).' });
  }
  if (!isReady(settings)) {
    return sendJson(res, 400, { error: 'Faltan llaves de Wompi. Configuralas en Ajustes.' });
  }

  const base = apiBase(settings);

  // 1) Tokenizar la tarjeta (la tokenización ocurre en el servidor)
  let tokenJson;
  try {
    const tokenRes = await fetch(`${base}/tokens/cards`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.publicKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        number: String(body.card_number || ''),
        exp_month: String(body.exp_month || ''),
        exp_year: String(body.exp_year || ''),
        cvc: String(body.cvc || ''),
        card_holder: 'CLIENTE WOMPI',
      }),
    });
    tokenJson = await tokenRes.json();
    if (!tokenRes.ok || !tokenJson?.data?.id) {
      return sendJson(res, 400, { step: 'tokenize', error: tokenJson });
    }
  } catch (error) {
    return sendJson(res, 502, { step: 'tokenize', error: { error: { reason: error.message } } });
  }

  // 2) Token de aceptación (de un solo uso)
  let acceptanceToken;
  try {
    const merchantRes = await fetch(`${base}/merchants/${encodeURIComponent(settings.publicKey)}`, {
      headers: { Authorization: `Bearer ${settings.publicKey}` },
    });
    const merchantJson = await merchantRes.json();
    acceptanceToken = merchantJson?.data?.presigned_acceptance?.acceptance_token;
    if (!merchantRes.ok || !acceptanceToken) {
      return sendJson(res, 400, { step: 'acceptance', error: merchantJson });
    }
  } catch (error) {
    return sendJson(res, 502, { step: 'acceptance', error: { error: { reason: error.message } } });
  }

  // 3) Crear la transacción con is_three_ds: false
  const email = String(body.email || '').trim() || 'cliente@example.com';
  const reference = `WCHK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const signature = crypto
    .createHash('sha256')
    .update(`${reference}${amount}COP${settings.integritySecret}`)
    .digest('hex');

  const installments = Number.parseInt(body.installments, 10);
  const sent = {
    acceptance_token: acceptanceToken,
    amount_in_cents: amount,
    currency: 'COP',
    customer_email: email,
    reference,
    signature,
    payment_method: {
      type: 'CARD',
      token: tokenJson.data.id,
      installments: Number.isFinite(installments) && installments > 0 ? installments : 1,
    },
    is_three_ds: false,
    billing_data: {
      address1: 'Cra 1 # 2-3',
      city: 'Bogotá',
      country: 'CO',
      email,
      first_name: 'CLIENTE',
      last_name: 'WOMPI',
      phone: '3000000000',
      postal_code: '110111',
      state: 'Bogotá D.C',
    },
  };

  let txRes;
  let txJson;
  try {
    txRes = await fetch(`${base}/transactions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.privateKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sent),
    });
    txJson = await txRes.json();
    if (!txRes.ok || !txJson?.data?.id) {
      return sendJson(res, txRes.status >= 400 && txRes.status < 500 ? txRes.status : 400, {
        step: 'transaction',
        error: txJson,
        wompi_request_sent: sent,
      });
    }
  } catch (error) {
    return sendJson(res, 502, {
      step: 'transaction',
      error: { error: { reason: error.message } },
      wompi_request_sent: sent,
    });
  }

  const tx = txJson.data;
  const card = {
    brand: tokenJson.data.brand || tx.payment_method?.brand || tx.payment_method?.extra?.brand || '',
    last_four: tokenJson.data.last_four || tx.payment_method?.extra?.last_four || '',
  };

  return sendJson(res, 200, {
    ok: true,
    transaction: tx,
    card,
    wompi_request_sent: sent,
    wompi_response: txJson,
  });
}

/* ------------------------------------------------ API: ajustes */

async function handleUnlock(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password || !safeEqual(password, settingsPassword())) {
    return sendJson(res, 401, { error: 'Contraseña incorrecta' });
  }
  const ttl = sessionTtlMs();
  const token = signSession(Date.now() + ttl);
  return sendJson(res, 200, { ok: true }, {
    'Set-Cookie': cookieHeader(req, token, Math.round(ttl / 1000)),
  });
}

function handleLock(req, res) {
  return sendJson(res, 200, { ok: true }, {
    'Set-Cookie': cookieHeader(req, '', 0),
  });
}

async function handleSaveSettings(req, res, current) {
  if (!isAuthed(req)) return sendJson(res, 401, { error: 'Settings password required' });
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }

  const env = body.env === 'production' ? 'production' : body.env === 'sandbox' ? 'sandbox' : null;
  if (!env) return sendJson(res, 400, { error: 'El ambiente debe ser sandbox o production.' });

  const next = {
    env,
    publicKey: String(body.publicKey || '').trim(),
    privateKey: String(body.privateKey || '').trim(),
    integritySecret: String(body.integritySecret || '').trim(),
    eventsSecret: String(body.eventsSecret || '').trim(),
  };

  if (next.publicKey && !next.publicKey.startsWith('pub_')) {
    return sendJson(res, 400, { error: 'La llave pública debe empezar por pub_.' });
  }
  if (next.privateKey && !next.privateKey.startsWith('prv_')) {
    return sendJson(res, 400, { error: 'La llave privada debe empezar por prv_.' });
  }

  try {
    await persistSettings(next);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }
  return sendJson(res, 200, { ok: true, message: 'Ajustes guardados.' });
}

async function handleClearSettings(req, res) {
  if (!isAuthed(req)) return sendJson(res, 401, { error: 'Settings password required' });
  try {
    await deletePersisted();
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }
  return sendJson(res, 200, { ok: true });
}

/* ------------------------------------------------ handler */

const routeOverrides = new WeakMap();

function createHandler(fixedPath) {
  return (req, res) => {
    try { routeOverrides.set(req, fixedPath); } catch {}
    return handler(req, res);
  };
}

async function handler(req, res) {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = routeOverrides.get(req) || url.pathname;
    const method = req.method || 'GET';

    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, ...publicConfig(await getSettings()) });
    }
    if (pathname === '/api/config' && method === 'GET') {
      return sendJson(res, 200, publicConfig(await getSettings()));
    }
    if (pathname === '/api/pay' && method === 'POST') {
      return await handlePay(req, res, await getSettings());
    }
    if (pathname === '/api/settings/unlock' && method === 'POST') {
      return await handleUnlock(req, res);
    }
    if (pathname === '/api/settings/lock' && method === 'POST') {
      return handleLock(req, res);
    }
    if (pathname === '/api/settings') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (method === 'DELETE' && !contentType.includes('application/json')) {
        return sendJson(res, 403, { error: 'Cross-site DELETE form submissions are forbidden' });
      }
      if (method === 'GET') {
        if (!isAuthed(req)) return sendJson(res, 401, { error: 'Settings password required' });
        return sendJson(res, 200, await getSettings());
      }
      if (method === 'PUT') {
        return await handleSaveSettings(req, res, await getSettings());
      }
      if (method === 'DELETE') {
        return await handleClearSettings(req, res);
      }
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    if (method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  } catch (error) {
    console.error('Error interno:', error);
    const detail = error && error.message ? error.message : String(error);
    if (!res.headersSent) return sendJson(res, 500, { error: 'Error interno del servidor.', detail });
    try { res.end(); } catch {}
  }
}

module.exports = { handler, createHandler, getSettings, isReady, apiBase, publicKeyHint, IS_VERCEL };
