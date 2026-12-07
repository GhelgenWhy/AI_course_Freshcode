'use strict';

/**
 * REST API застосунку.
 *
 * Маршрути:
 *   GET    /api/health              — перевірка стану сервера
 *   GET    /api/todos?filter=all    — список завдань + статистика
 *   POST   /api/todos               — створити завдання { title }
 *   PATCH  /api/todos/:id           — оновити { title?, completed? }
 *   DELETE /api/todos/:id           — видалити завдання
 *   DELETE /api/todos?filter=completed — видалити всі виконані
 */

const { HttpError, readJsonBody } = require('./http');
const store = require('./db');

const MAX_TITLE_LENGTH = 200;
const ALLOWED_FILTERS = new Set(['all', 'active', 'completed']);

/* ------------------------------------------------------------------ */
/* Валідація                                                           */
/* ------------------------------------------------------------------ */

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeTitle(value) {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Поле "title" є обовʼязковим і має бути рядком');
  }

  const title = value.trim().replace(/\s+/g, ' ');

  if (!title) {
    throw new HttpError(400, 'Назва завдання не може бути порожньою');
  }

  if (title.length > MAX_TITLE_LENGTH) {
    throw new HttpError(400, `Назва завдання не може бути довшою за ${MAX_TITLE_LENGTH} символів`);
  }

  return title;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function parseId(value) {
  const id = Number(value);

  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, 'Ідентифікатор завдання має бути додатним цілим числом');
  }

  return id;
}

/**
 * @param {string | null} value
 * @returns {'all' | 'active' | 'completed'}
 */
function parseFilter(value) {
  if (value === null || value === '') return 'all';

  if (!ALLOWED_FILTERS.has(value)) {
    throw new HttpError(400, 'Параметр "filter" може мати значення: all, active, completed');
  }

  return /** @type {'all' | 'active' | 'completed'} */ (value);
}

/* ------------------------------------------------------------------ */
/* Обробники                                                           */
/* ------------------------------------------------------------------ */

async function handleHealth() {
  return {
    status: 200,
    body: {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      database: store.getDatabasePath(),
      storage: 'sqlite',
      node: process.version
    }
  };
}

async function handleList({ url }) {
  const filter = parseFilter(url.searchParams.get('filter'));

  return {
    status: 200,
    body: {
      todos: store.listTodos(filter),
      stats: store.getStats(),
      filter
    }
  };
}

async function handleCreate({ req }) {
  const body = await readJsonBody(req);
  const title = normalizeTitle(body.title);
  const todo = store.createTodo(title);

  return { status: 201, body: { todo } };
}

async function handleUpdate({ req, params }) {
  const id = parseId(params.id);
  const body = await readJsonBody(req);

  /** @type {{ title?: string, completed?: boolean }} */
  const patch = {};

  if (Object.prototype.hasOwnProperty.call(body, 'title')) {
    patch.title = normalizeTitle(body.title);
  }

  if (Object.prototype.hasOwnProperty.call(body, 'completed')) {
    if (typeof body.completed !== 'boolean') {
      throw new HttpError(400, 'Поле "completed" має бути true або false');
    }
    patch.completed = body.completed;
  }

  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, 'Немає що оновлювати: передайте "title" та/або "completed"');
  }

  const todo = store.updateTodo(id, patch);

  if (!todo) {
    throw new HttpError(404, `Завдання з id=${id} не знайдено`);
  }

  return { status: 200, body: { todo } };
}

async function handleDelete({ params }) {
  const id = parseId(params.id);

  if (!store.deleteTodo(id)) {
    throw new HttpError(404, `Завдання з id=${id} не знайдено`);
  }

  return { status: 200, body: { success: true, id } };
}

async function handleClearCompleted({ url }) {
  const filter = url.searchParams.get('filter');

  if (filter !== 'completed') {
    throw new HttpError(400, 'Для масового видалення передайте ?filter=completed');
  }

  return { status: 200, body: { success: true, removed: store.clearCompleted() } };
}

/* ------------------------------------------------------------------ */
/* Маршрутизація                                                       */
/* ------------------------------------------------------------------ */

const ROUTES = [
  { method: 'GET', path: '/api/health', handler: handleHealth },
  { method: 'GET', path: '/api/todos', handler: handleList },
  { method: 'POST', path: '/api/todos', handler: handleCreate },
  { method: 'DELETE', path: '/api/todos', handler: handleClearCompleted },
  { method: 'PATCH', path: '/api/todos/:id', handler: handleUpdate },
  { method: 'DELETE', path: '/api/todos/:id', handler: handleDelete }
];

/**
 * Зіставляє шлях із шаблоном виду `/api/todos/:id`.
 * @returns {Record<string, string> | null}
 */
function matchPath(pattern, pathname) {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);

  if (patternParts.length !== pathParts.length) return null;

  /** @type {Record<string, string>} */
  const params = {};

  for (let i = 0; i < patternParts.length; i += 1) {
    const patternPart = patternParts[i];
    const pathPart = pathParts[i];

    if (patternPart.startsWith(':')) {
      params[patternPart.slice(1)] = decodeURIComponent(pathPart);
    } else if (patternPart !== pathPart) {
      return null;
    }
  }

  return params;
}

/**
 * Створює обробник для всіх `/api/*` запитів.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, url: URL) => Promise<void>}
 */
function createApiHandler() {
  return async function handleApiRequest(req, res, url) {
    const method = req.method ?? 'GET';
    let matched = null;

    for (const route of ROUTES) {
      if (route.method !== method) continue;
      const params = matchPath(route.path, url.pathname);
      if (params) {
        matched = { route, params };
        break;
      }
    }

    if (!matched) {
      const pathExists = ROUTES.some((route) => matchPath(route.path, url.pathname) !== null);

      if (pathExists) {
        throw new HttpError(405, `Метод ${method} не підтримується для ${url.pathname}`);
      }

      throw new HttpError(404, `Маршрут ${method} ${url.pathname} не знайдено`);
    }

    const result = await matched.route.handler({ req, res, url, params: matched.params });

    const body = JSON.stringify(result.body ?? null);
    res.writeHead(result.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store'
    });
    res.end(body);
  };
}

module.exports = {
  createApiHandler,
  matchPath,
  ROUTES,
  MAX_TITLE_LENGTH
};
