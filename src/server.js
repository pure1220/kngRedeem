const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const STOCK_DIR = path.resolve(process.env.STOCK_DIR || path.join(DATA_DIR, 'stock'));
const SOLD_DIR = path.resolve(process.env.SOLD_DIR || path.join(DATA_DIR, 'sold'));
const CDK_FILE = path.resolve(process.env.CDK_FILE || path.join(DATA_DIR, 'cdks.json'));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const PORT = Number(process.env.PORT || 3000);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const REDEEM_BASE_URL = normalizeBaseUrl(process.env.REDEEM_BASE_URL || 'http://118.89.30.247:8080/');

const RANDOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let redeemQueue = Promise.resolve();

function normalizeBaseUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '';
  return url.endsWith('/') ? url : `${url}/`;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function ensureStorage() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(STOCK_DIR, { recursive: true });
  await fs.mkdir(SOLD_DIR, { recursive: true });

  try {
    await fs.access(CDK_FILE);
  } catch {
    await writeJson(CDK_FILE, []);
  }
}

async function readJson(file, fallback) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      const error = new Error('Request body is too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  if (!chunks.length) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Request body must be valid JSON');
    error.status = 400;
    throw error;
  }
}

function normalizeCdk(value) {
  return String(value || '').trim().toUpperCase();
}

function validateProduct(product) {
  const value = String(product || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    const error = new Error('product 只能包含字母、数字、下划线或中划线，长度 1-64');
    error.status = 400;
    throw error;
  }
  return value;
}

function validatePositiveInt(value, name, max = 10000) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0 || number > max) {
    const error = new Error(`${name} 必须是 1-${max} 的整数`);
    error.status = 400;
    throw error;
  }
  return number;
}

function randomCode(length = 12) {
  let output = '';
  const bytes = crypto.randomBytes(length);
  for (const byte of bytes) {
    output += RANDOM_ALPHABET[byte % RANDOM_ALPHABET.length];
  }
  return output;
}

function getBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return String(req.headers['x-admin-token'] || '').trim();
}

function assertAdmin(req) {
  if (!ADMIN_TOKEN) return;
  if (getBearerToken(req) !== ADMIN_TOKEN) {
    const error = new Error('Admin token is invalid');
    error.status = 401;
    throw error;
  }
}

function enqueueRedeem(task) {
  const run = redeemQueue.then(task, task);
  redeemQueue = run.catch(() => {});
  return run;
}

function stockFile(product) {
  return path.join(STOCK_DIR, `${product}.txt`);
}

function soldFile(product) {
  return path.join(SOLD_DIR, `${product}.jsonl`);
}

async function readStock(product) {
  try {
    const raw = await fs.readFile(stockFile(product), 'utf8');
    return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeStock(product, accounts) {
  const content = accounts.length ? `${accounts.join('\n')}\n` : '';
  await fs.writeFile(stockFile(product), content, 'utf8');
}

async function appendSold(product, records) {
  if (!records.length) return;
  const content = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
  await fs.appendFile(soldFile(product), content, 'utf8');
}

async function createCdks(req, res) {
  assertAdmin(req);
  const body = await readBody(req);
  const product = validateProduct(body.product);
  const qty = validatePositiveInt(body.qty, 'qty', 10000);
  const count = validatePositiveInt(body.count || 1, 'count', 1000);
  const cdks = await readJson(CDK_FILE, []);
  const existing = new Set(cdks.map((item) => item.cdk));
  const created = [];

  while (created.length < count) {
    const code = randomCode(12);
    const cdk = `${code}-${qty}`;
    if (existing.has(cdk)) continue;

    existing.add(cdk);
    created.push({
      cdk,
      code,
      product,
      qty,
      status: 'unused',
      createdAt: new Date().toISOString(),
      usedAt: null
    });
  }

  await writeJson(CDK_FILE, cdks.concat(created));
  sendJson(res, 201, { cdks: created.map((item) => item.cdk), items: created });
}

async function redeemCdk(req, res) {
  const body = await readBody(req);
  const requestedCdk = normalizeCdk(body.cdk);
  if (!requestedCdk) {
    sendJson(res, 400, { error: 'cdk 不能为空' });
    return;
  }

  const result = await enqueueRedeem(async () => {
    const cdks = await readJson(CDK_FILE, []);
    const record = cdks.find((item) => normalizeCdk(item.cdk) === requestedCdk);

    if (!record) {
      return { status: 404, body: { error: 'CDK 不存在' } };
    }

    if (record.status !== 'unused') {
      return {
        status: 409,
        body: {
          error: 'CDK 已经被兑换',
          usedAt: record.usedAt || null
        }
      };
    }

    const accounts = await readStock(record.product);
    if (accounts.length < record.qty) {
      return {
        status: 409,
        body: {
          error: '库存不足',
          product: record.product,
          need: record.qty,
          available: accounts.length
        }
      };
    }

    const picked = accounts.slice(0, record.qty);
    const remaining = accounts.slice(record.qty);
    const usedAt = new Date().toISOString();
    const redemptionId = crypto.randomUUID();

    await writeStock(record.product, remaining);
    await appendSold(record.product, picked.map((account) => ({
      redemptionId,
      cdk: record.cdk,
      product: record.product,
      account,
      soldAt: usedAt
    })));

    record.status = 'used';
    record.usedAt = usedAt;
    record.redemptionId = redemptionId;
    await writeJson(CDK_FILE, cdks);

    return {
      status: 200,
      body: {
        cdk: record.cdk,
        product: record.product,
        qty: record.qty,
        redeemedAt: usedAt,
        accounts: picked
      }
    };
  });

  sendJson(res, result.status, result.body);
}

async function listCdks(req, res, url) {
  assertAdmin(req);
  const product = url.searchParams.get('product');
  const status = url.searchParams.get('status');
  let items = await readJson(CDK_FILE, []);

  if (product) items = items.filter((item) => item.product === product);
  if (status) items = items.filter((item) => item.status === status);

  sendJson(res, 200, { total: items.length, items });
}

async function getStock(req, res, product) {
  assertAdmin(req);
  const safeProduct = validateProduct(product);
  const accounts = await readStock(safeProduct);
  sendJson(res, 200, {
    product: safeProduct,
    count: accounts.length,
    preview: accounts.slice(0, 10)
  });
}

async function serveStatic(req, res, url) {
  const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));

  if (!file.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  try {
    const content = await fs.readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8'
    }[ext] || 'application/octet-stream';

    res.writeHead(200, { 'content-type': type });
    res.end(content);
  } catch (error) {
    if (error.code === 'ENOENT') {
      sendText(res, 404, 'Not found');
      return;
    }
    throw error;
  }
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/config') {
    sendJson(res, 200, { redeemBaseUrl: REDEEM_BASE_URL });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/cdk/create') {
    await createCdks(req, res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/cdk/list') {
    await listCdks(req, res, url);
    return;
  }

  const stockMatch = url.pathname.match(/^\/api\/admin\/stock\/([^/]+)$/);
  if (req.method === 'GET' && stockMatch) {
    await getStock(req, res, stockMatch[1]);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/redeem') {
    await redeemCdk(req, res);
    return;
  }

  if (req.method === 'GET') {
    await serveStatic(req, res, url);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

async function main() {
  await ensureStorage();

  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error.status || 500;
      sendJson(res, status, {
        error: status === 500 ? 'Internal server error' : error.message
      });
      if (status === 500) console.error(error);
    });
  });

  server.listen(PORT, () => {
    console.log(`Redeem server listening on http://localhost:${PORT}`);
    if (!ADMIN_TOKEN) {
      console.warn('ADMIN_TOKEN is not set. Admin APIs are open in this local first version.');
    }
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
