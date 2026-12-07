'use strict';

/**
 * ToDo List — HTTP-сервер.
 *
 * Запуск: `npm start` (або `node server.js`).
 * Стек: Node.js built-in `http` + `node:sqlite`, без зовнішніх залежностей.
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { HttpError, sendJson } = require('./src/http');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_PORT = 3000;
const DEFAULT_HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'"
  );
}

/**
 * Безпечно перетворює URL-шлях у абсолютний шлях усередині public/.
 * @returns {string | null} null, якщо шлях виходить за межі public/
 */
function resolvePublicPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes('\0')) return null;

  // Розбиваємо шлях на сегменти та відхиляємо будь-які спроби вийти вище public/.
  // Це надійніше, ніж покладатися на те, що path.normalize «затисне» `..` у корені.
  const segments = decoded.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return null;

  const resolved = path.resolve(PUBLIC_DIR, segments.join('/'));
  const prefix = PUBLIC_DIR + path.sep;

  if (resolved !== PUBLIC_DIR && !resolved.startsWith(prefix)) return null;

  return resolved;
}

async function sendFile(req, res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[ext] ?? 'application/octet-stream';

  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'Last-Modified': stat.mtime.toUTCString()
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('end', resolve);
    stream.pipe(res);
  });
}

/**
 * Віддає статичні файли фронтенду.
 */
async function serveStatic(req, res, pathname) {
  const wantsHtml = !path.extname(pathname);

  let target = resolvePublicPath(pathname === '/' ? '/index.html' : pathname);
  if (!target) throw new HttpError(403, 'Доступ заборонено');

  let stat = await fsp.stat(target).catch(() => null);

  if (stat?.isDirectory()) {
    target = path.join(target, 'index.html');
    stat = await fsp.stat(target).catch(() => null);
  }

  if (!stat?.isFile()) {
    // Односторінковий застосунок: невідомий шлях без розширення віддає index.html
    if (!wantsHtml) throw new HttpError(404, 'Файл не знайдено');

    target = path.join(PUBLIC_DIR, 'index.html');
    stat = await fsp.stat(target).catch(() => null);

    if (!stat?.isFile()) throw new HttpError(404, 'Файл не знайдено');
  }

  await sendFile(req, res, target, stat);
}

/**
 * Створює HTTP-сервер (без запуску прослуховування порту).
 */
function createServer() {
  // Ліниве підключення, щоб повідомлення про відсутній node:sqlite
  // з'являлося під час запуску, а не під час імпорту модуля в тестах.
  const { createApiHandler } = require('./src/api');
  const handleApi = createApiHandler();

  return http.createServer(async (req, res) => {
    const startedAt = process.hrtime.bigint();
    applySecurityHeaders(res);

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const status = res.statusCode;
      const mark = status >= 500 ? '✖' : status >= 400 ? '▲' : '✔';
      console.log(
        `${mark} ${req.method} ${req.url} → ${status} (${durationMs.toFixed(1)} мс)`
      );
    });

    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new HttpError(405, `Метод ${req.method} не підтримується`);
      }

      await serveStatic(req, res, url.pathname);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;

      if (status >= 500) {
        console.error('Необроблена помилка:', error);
      }

      if (res.headersSent) {
        res.destroy();
        return;
      }

      sendJson(res, status, {
        error: status >= 500 ? 'Внутрішня помилка сервера' : error.message,
        ...(error instanceof HttpError && error.details ? error.details : {})
      });
    }
  });
}

/**
 * Запускає сервер і підключає базу даних.
 */
function startServer({ port = Number(process.env.PORT) || DEFAULT_PORT, host = process.env.HOST || DEFAULT_HOST } = {}) {
  const store = require('./src/db');
  store.openDatabase();

  const server = createServer();

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`\n✖ Порт ${port} уже зайнятий. Запустіть з іншим портом: PORT=4000 npm start\n`);
    } else {
      console.error('\n✖ Не вдалося запустити сервер:', error.message, '\n');
    }
    process.exit(1);
  });

  server.listen(port, host, () => {
    const actualPort = server.address().port;
    const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;

    console.log('');
    console.log('  ┌──────────────────────────────────────────────┐');
    console.log('  │   ✓  ToDo List — сервер запущено             │');
    console.log('  └──────────────────────────────────────────────┘');
    console.log('');
    console.log(`   Локальна адреса :  http://${displayHost}:${actualPort}`);
    console.log(`   API             :  http://${displayHost}:${actualPort}/api/todos`);
    console.log(`   База даних      :  ${store.getDatabasePath()}`);
    console.log(`   Node.js         :  ${process.version}`);
    console.log('');
    console.log('   Зупинити сервер :  Ctrl + C');
    console.log('');
  });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`\n${signal}: зупиняю сервер…`);
    server.close(() => {
      store.closeDatabase();
      console.log('Сервер зупинено. Дані збережено у SQLite.');
      process.exit(0);
    });

    // Якщо якийсь запит «завис», не чекаємо вічно
    setTimeout(() => {
      store.closeDatabase();
      process.exit(0);
    }, 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createServer, startServer, resolvePublicPath, MIME_TYPES };
