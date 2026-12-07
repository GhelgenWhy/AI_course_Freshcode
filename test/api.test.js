'use strict';

/**
 * Інтеграційні тести API.
 * Запуск: npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-app-test-'));
process.env.TODO_DB_PATH = path.join(tempDir, 'test.db');

const { createServer } = require('../server');
const store = require('../src/db');

/** @type {import('node:http').Server} */
let server;
let baseUrl;

test.before(async () => {
  store.openDatabase();
  server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  store.closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function call(method, url, body) {
  const response = await fetch(`${baseUrl}${url}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }

  return { status: response.status, json, text, headers: response.headers };
}

test('GET /api/health повертає стан сервера', async () => {
  const { status, json } = await call('GET', '/api/health');
  assert.equal(status, 200);
  assert.equal(json.status, 'ok');
  assert.equal(json.storage, 'sqlite');
});

test('повний цикл: створення → читання → оновлення → видалення', async () => {
  const created = await call('POST', '/api/todos', { title: '  Купити молоко  ' });
  assert.equal(created.status, 201);
  assert.equal(created.json.todo.title, 'Купити молоко');
  assert.equal(created.json.todo.completed, false);

  const id = created.json.todo.id;

  const list = await call('GET', '/api/todos');
  assert.equal(list.status, 200);
  assert.equal(list.json.todos.length, 1);
  assert.deepEqual(list.json.stats, { total: 1, active: 1, completed: 0 });

  const patched = await call('PATCH', `/api/todos/${id}`, { completed: true });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.todo.completed, true);

  const completedList = await call('GET', '/api/todos?filter=completed');
  assert.equal(completedList.json.todos.length, 1);

  const activeList = await call('GET', '/api/todos?filter=active');
  assert.equal(activeList.json.todos.length, 0);

  const renamed = await call('PATCH', `/api/todos/${id}`, { title: 'Купити хліб' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.todo.title, 'Купити хліб');

  const removed = await call('DELETE', `/api/todos/${id}`);
  assert.equal(removed.status, 200);
  assert.equal(removed.json.success, true);

  const afterDelete = await call('GET', '/api/todos');
  assert.equal(afterDelete.json.todos.length, 0);
});

test('валідація вхідних даних', async () => {
  const emptyTitle = await call('POST', '/api/todos', { title: '   ' });
  assert.equal(emptyTitle.status, 400);

  const missingTitle = await call('POST', '/api/todos', {});
  assert.equal(missingTitle.status, 400);

  const tooLong = await call('POST', '/api/todos', { title: 'x'.repeat(201) });
  assert.equal(tooLong.status, 400);

  const created = await call('POST', '/api/todos', { title: 'Перевірка' });
  const id = created.json.todo.id;

  const badCompleted = await call('PATCH', `/api/todos/${id}`, { completed: 'yes' });
  assert.equal(badCompleted.status, 400);

  const noFields = await call('PATCH', `/api/todos/${id}`, {});
  assert.equal(noFields.status, 400);

  const badFilter = await call('GET', '/api/todos?filter=whatever');
  assert.equal(badFilter.status, 400);

  await call('DELETE', `/api/todos/${id}`);
});

test('некоректний id та неіснуючі завдання', async () => {
  const badId = await call('DELETE', '/api/todos/abc');
  assert.equal(badId.status, 400);

  const missing = await call('DELETE', '/api/todos/999999');
  assert.equal(missing.status, 404);

  const missingPatch = await call('PATCH', '/api/todos/999999', { completed: true });
  assert.equal(missingPatch.status, 404);
});

test('масове видалення виконаних завдань', async () => {
  const a = await call('POST', '/api/todos', { title: 'Завдання A' });
  const b = await call('POST', '/api/todos', { title: 'Завдання B' });
  await call('POST', '/api/todos', { title: 'Завдання C' });

  await call('PATCH', `/api/todos/${a.json.todo.id}`, { completed: true });
  await call('PATCH', `/api/todos/${b.json.todo.id}`, { completed: true });

  const cleared = await call('DELETE', '/api/todos?filter=completed');
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.removed, 2);

  const list = await call('GET', '/api/todos');
  assert.equal(list.json.todos.length, 1);
  assert.equal(list.json.todos[0].title, 'Завдання C');
});

test('фронтенд віддається, а вихід за межі public/ заблокований', async () => {
  const index = await fetch(`${baseUrl}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type') ?? '', /text\/html/);
  const html = await index.text();
  assert.match(html, /Мої <span class="gradient-text">завдання<\/span>/);

  const traversal = await fetch(`${baseUrl}/..%2fpackage.json`);
  assert.equal(traversal.status, 403);

  const unknown = await fetch(`${baseUrl}/api/unknown`);
  assert.equal(unknown.status, 404);
});

test('дані зберігаються у файлі SQLite', async () => {
  await call('POST', '/api/todos', { title: 'Перевірка персистентності' });

  const dbFile = process.env.TODO_DB_PATH;
  assert.ok(fs.existsSync(dbFile), 'файл бази даних має існувати');

  // Перезапуск шару БД: завдання мають залишитися у файлі, а не в памʼяті
  store.closeDatabase();
  store.openDatabase();

  const rows = store.listTodos();
  assert.ok(
    rows.some((row) => row.title === 'Перевірка персистентності'),
    'завдання має читатися з файлу після повторного відкриття бази'
  );
});
