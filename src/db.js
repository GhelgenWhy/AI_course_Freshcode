'use strict';

/**
 * Шар збереження даних.
 *
 * Завдання зберігаються у файловій базі SQLite (файл `data/todos.db`).
 * Використовується вбудований модуль Node.js `node:sqlite` (Node.js 22.5+),
 * тому проєкт не потребує жодних зовнішніх залежностей і компіляції
 * нативних модулів.
 */

const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  throw new Error(
    [
      '',
      'Не вдалося завантажити вбудований модуль node:sqlite.',
      `Поточна версія Node.js: ${process.version}`,
      'Потрібен Node.js 22.5 або новіший (рекомендовано Node.js 24 LTS).',
      'Завантажити актуальну версію: https://nodejs.org',
      ''
    ].join('\n'),
    { cause: error }
  );
}

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'todos.db');

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS todos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    completed  INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
  );
`;

const CREATE_INDEX_SQL = `
  CREATE INDEX IF NOT EXISTS idx_todos_completed_created
    ON todos (completed, created_at DESC);
`;

/** @type {import('node:sqlite').DatabaseSync | null} */
let db = null;
/** @type {string | null} */
let activeDbPath = null;

function resolveDbPath() {
  const fromEnv = process.env.TODO_DB_PATH;
  return fromEnv ? path.resolve(fromEnv) : DEFAULT_DB_PATH;
}

function nowIso() {
  return new Date().toISOString();
}

function toPublicTodo(row) {
  return {
    id: row.id,
    title: row.title,
    completed: row.completed === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Відкриває (за потреби створює) базу даних і готує схему.
 * @returns {import('node:sqlite').DatabaseSync}
 */
function openDatabase() {
  if (db) return db;

  activeDbPath = resolveDbPath();
  fs.mkdirSync(path.dirname(activeDbPath), { recursive: true });

  db = new DatabaseSync(activeDbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(CREATE_TABLE_SQL);
  db.exec(CREATE_INDEX_SQL);

  return db;
}

function getDatabase() {
  return openDatabase();
}

/**
 * Повертає список завдань. Активні завдання йдуть першими,
 * всередині групи — найновіші зверху.
 *
 * @param {'all' | 'active' | 'completed'} [filter]
 */
function listTodos(filter = 'all') {
  const database = getDatabase();
  const where =
    filter === 'active' ? 'WHERE completed = 0' : filter === 'completed' ? 'WHERE completed = 1' : '';

  const rows = database
    .prepare(`SELECT * FROM todos ${where} ORDER BY completed ASC, created_at DESC, id DESC`)
    .all();

  return rows.map(toPublicTodo);
}

function getTodo(id) {
  const row = getDatabase().prepare('SELECT * FROM todos WHERE id = ?').get(id);
  return row ? toPublicTodo(row) : null;
}

/**
 * @param {string} title
 */
function createTodo(title) {
  const database = getDatabase();
  const timestamp = nowIso();

  const result = database
    .prepare('INSERT INTO todos (title, completed, created_at, updated_at) VALUES (?, 0, ?, ?)')
    .run(title, timestamp, timestamp);

  return getTodo(Number(result.lastInsertRowid));
}

/**
 * Часткове оновлення завдання.
 *
 * @param {number} id
 * @param {{ title?: string, completed?: boolean }} patch
 * @returns {object | null} оновлене завдання або null, якщо його не існує
 */
function updateTodo(id, patch) {
  const database = getDatabase();

  if (!getTodo(id)) return null;

  const sets = [];
  const values = [];

  if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
    sets.push('title = ?');
    values.push(patch.title);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'completed')) {
    sets.push('completed = ?');
    values.push(patch.completed ? 1 : 0);
  }

  if (sets.length === 0) return getTodo(id);

  sets.push('updated_at = ?');
  values.push(nowIso());
  values.push(id);

  database.prepare(`UPDATE todos SET ${sets.join(', ')} WHERE id = ?`).run(...values);

  return getTodo(id);
}

/**
 * @param {number} id
 * @returns {boolean} true, якщо завдання було видалено
 */
function deleteTodo(id) {
  const result = getDatabase().prepare('DELETE FROM todos WHERE id = ?').run(id);
  return result.changes > 0;
}

/**
 * Видаляє всі виконані завдання.
 * @returns {number} кількість видалених записів
 */
function clearCompleted() {
  const result = getDatabase().prepare('DELETE FROM todos WHERE completed = 1').run();
  return Number(result.changes);
}

/**
 * @returns {{ total: number, active: number, completed: number }}
 */
function getStats() {
  const row = getDatabase()
    .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(completed), 0) AS completed FROM todos')
    .get();

  const total = Number(row.total);
  const completed = Number(row.completed);

  return { total, active: total - completed, completed };
}

function getDatabasePath() {
  return activeDbPath ?? resolveDbPath();
}

function closeDatabase() {
  if (!db) return;
  try {
    db.close();
  } finally {
    db = null;
    activeDbPath = null;
  }
}

module.exports = {
  openDatabase,
  getDatabase,
  listTodos,
  getTodo,
  createTodo,
  updateTodo,
  deleteTodo,
  clearCompleted,
  getStats,
  getDatabasePath,
  closeDatabase
};
