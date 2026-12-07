'use strict';

/**
 * ToDo List — клієнтська логіка.
 * Дані завжди читаються та змінюються через REST API сервера;
 * у браузері зберігається лише обрана тема оформлення.
 */

const API_TODOS = '/api/todos';
const THEME_KEY = 'todo-theme';
const MAX_TITLE_LENGTH = 200;

const els = {
  form: document.getElementById('composer'),
  input: document.getElementById('new-todo'),
  submit: document.getElementById('submit-btn'),
  list: document.getElementById('todo-list'),
  empty: document.getElementById('empty'),
  emptyTitle: document.getElementById('empty-title'),
  emptyText: document.getElementById('empty-text'),
  filters: document.getElementById('filters'),
  clearCompleted: document.getElementById('clear-completed'),
  progressLabel: document.getElementById('progress-label'),
  progressPercent: document.getElementById('progress-percent'),
  progressTrack: document.getElementById('progress-track'),
  progressFill: document.getElementById('progress-fill'),
  alert: document.getElementById('alert'),
  alertText: document.getElementById('alert-text'),
  alertRetry: document.getElementById('alert-retry'),
  hint: document.getElementById('hint'),
  toasts: document.getElementById('toasts'),
  themeToggle: document.getElementById('theme-toggle'),
  today: document.getElementById('today'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text')
};

const state = {
  todos: [],
  filter: 'all',
  loading: true,
  online: true,
  error: null
};

/** Ідентифікатори, які вже були на екрані — щоб анімувати лише нові картки. */
const seenIds = new Set();

/* ------------------------------------------------------------------ */
/* Утиліти                                                             */
/* ------------------------------------------------------------------ */

const timeFormatter = new Intl.DateTimeFormat('uk-UA', {
  hour: '2-digit',
  minute: '2-digit'
});

const dateTimeFormatter = new Intl.DateTimeFormat('uk-UA', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit'
});

const dateFormatter = new Intl.DateTimeFormat('uk-UA', {
  weekday: 'long',
  day: 'numeric',
  month: 'long'
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function plural(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

function greeting() {
  const hour = new Date().getHours();
  if (hour < 6) return 'Доброї ночі';
  if (hour < 12) return 'Доброго ранку';
  if (hour < 18) return 'Доброго дня';
  return 'Доброго вечора';
}

function sortTodos(list) {
  return list.slice().sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;

    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (diff !== 0 && Number.isFinite(diff)) return diff;

    return b.id - a.id;
  });
}

/**
 * Виклик API з однаковою обробкою помилок.
 */
async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...options
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = payload && payload.error ? payload.error : `Помилка сервера (${response.status})`;
    throw new Error(message);
  }

  return payload;
}

/* ------------------------------------------------------------------ */
/* Тост-повідомлення                                                   */
/* ------------------------------------------------------------------ */

function toast(message, variant = 'success') {
  const el = document.createElement('div');
  el.className = `toast toast--${variant}`;
  el.textContent = message;
  els.toasts.appendChild(el);

  setTimeout(() => {
    el.classList.add('is-leaving');
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400);
  }, 2600);
}

/* ------------------------------------------------------------------ */
/* Тема                                                                */
/* ------------------------------------------------------------------ */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* приватний режим — не критично */
  }
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {
    saved = null;
  }

  const theme = saved === 'light' || saved === 'dark' ? saved : 'dark';
  document.documentElement.dataset.theme = theme;

  els.themeToggle.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
  });
}

/* ------------------------------------------------------------------ */
/* Відображення                                                        */
/* ------------------------------------------------------------------ */

function getStats() {
  const total = state.todos.length;
  const completed = state.todos.filter((todo) => todo.completed).length;
  return { total, completed, active: total - completed };
}

function renderProgress() {
  const { total, completed } = getStats();
  const percent = total === 0 ? 0 : Math.round((completed / total) * 100);

  if (total === 0) {
    els.progressLabel.textContent = 'Ще немає завдань';
  } else if (completed === total) {
    els.progressLabel.textContent = `Усі ${total} ${plural(total, ['завдання', 'завдання', 'завдань'])} виконано`;
  } else {
    els.progressLabel.textContent = `Виконано ${completed} з ${total}`;
  }

  els.progressPercent.textContent = `${percent}%`;
  els.progressFill.style.width = `${percent}%`;
  els.progressTrack.setAttribute('aria-valuenow', String(percent));
}

function renderFilters() {
  const { total, active, completed } = getStats();
  const counts = { all: total, active, completed };

  els.filters.querySelectorAll('[data-filter]').forEach((button) => {
    const filter = button.dataset.filter;
    const isActive = filter === state.filter;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));

    const counter = button.querySelector('[data-count]');
    if (counter) counter.textContent = String(counts[filter] ?? 0);
  });

  els.clearCompleted.disabled = completed === 0;
}

function renderStatus() {
  els.statusDot.classList.toggle('is-online', state.online);
  els.statusDot.classList.toggle('is-offline', !state.online);

  if (!state.online) {
    els.statusText.textContent = 'Немає зв’язку із сервером';
    return;
  }

  const { total } = getStats();
  els.statusText.textContent =
    total === 0
      ? 'Сервер онлайн · список порожній'
      : `Сервер онлайн · ${total} ${plural(total, ['завдання', 'завдання', 'завдань'])}`;
}

function visibleTodos() {
  if (state.filter === 'active') return state.todos.filter((todo) => !todo.completed);
  if (state.filter === 'completed') return state.todos.filter((todo) => todo.completed);
  return state.todos;
}

function createTodoElement(todo) {
  const li = document.createElement('li');
  li.className = `todo${todo.completed ? ' is-done' : ''}`;
  li.dataset.id = String(todo.id);

  if (!seenIds.has(todo.id)) {
    li.classList.add('is-new');
    seenIds.add(todo.id);
  }

  /* --- чекбокс --- */
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'checkbox';
  checkbox.checked = todo.completed;
  checkbox.dataset.role = 'toggle';
  checkbox.dataset.id = String(todo.id);
  checkbox.setAttribute(
    'aria-label',
    todo.completed ? `Позначити «${todo.title}» як невиконане` : `Позначити «${todo.title}» як виконане`
  );
  checkbox.addEventListener('change', () => {
    toggleTodo(todo.id, checkbox.checked, li);
  });

  /* --- текст --- */
  const body = document.createElement('div');
  body.className = 'todo__body';

  const title = document.createElement('span');
  title.className = 'todo__title';
  title.textContent = todo.title;
  title.dataset.role = 'title';
  title.dataset.id = String(todo.id);
  title.title = 'Двічі клікніть, щоб змінити назву';
  title.addEventListener('dblclick', () => beginEdit(todo, title));

  const meta = document.createElement('span');
  meta.className = 'todo__meta';

  const created = document.createElement('span');
  const createdDate = new Date(todo.createdAt);
  created.textContent = Number.isNaN(createdDate.getTime())
    ? '—'
    : `створено ${timeFormatter.format(createdDate)}`;
  created.title = Number.isNaN(createdDate.getTime())
    ? ''
    : `Створено: ${dateTimeFormatter.format(createdDate)}`;
  meta.appendChild(created);

  if (todo.completed) {
    const dot = document.createElement('span');
    dot.className = 'todo__meta-dot';
    const done = document.createElement('span');
    done.textContent = 'виконано';
    meta.append(dot, done);
  }

  body.append(title, meta);

  /* --- видалення --- */
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'todo__delete';
  remove.dataset.role = 'delete';
  remove.dataset.id = String(todo.id);
  remove.setAttribute('aria-label', `Видалити завдання «${todo.title}»`);
  remove.title = 'Видалити';
  remove.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#icon-trash" /></svg>';
  remove.addEventListener('click', () => deleteTodo(todo.id, li));

  li.append(checkbox, body, remove);
  return li;
}

function renderSkeletons() {
  els.list.replaceChildren();
  for (let i = 0; i < 3; i += 1) {
    const li = document.createElement('li');
    li.className = 'skeleton';
    li.innerHTML =
      '<span class="skeleton__box"></span><span class="skeleton__line"></span><span class="skeleton__box"></span>';
    els.list.appendChild(li);
  }
}

function renderList() {
  if (state.loading) {
    renderSkeletons();
    els.empty.hidden = true;
    els.hint.hidden = true;
    return;
  }

  const items = visibleTodos();

  els.list.replaceChildren();
  const fragment = document.createDocumentFragment();
  items.forEach((todo) => fragment.appendChild(createTodoElement(todo)));
  els.list.appendChild(fragment);

  const isEmpty = items.length === 0;
  els.empty.hidden = !isEmpty;

  if (isEmpty) {
    if (state.todos.length === 0) {
      els.emptyTitle.textContent = 'Список порожній';
      els.emptyText.textContent = 'Додайте перше завдання — і воно збережеться на сервері у SQLite.';
    } else if (state.filter === 'active') {
      els.emptyTitle.textContent = 'Немає активних завдань';
      els.emptyText.textContent = 'Усе виконано. Гарна робота! Перемкніть фільтр, щоб побачити виконані.';
    } else if (state.filter === 'completed') {
      els.emptyTitle.textContent = 'Ще нічого не виконано';
      els.emptyText.textContent = 'Позначте завдання як виконане — і воно з’явиться тут.';
    }
  }

  els.hint.hidden = state.todos.length === 0;
}

function render() {
  const focus = document.activeElement;
  const focusInfo =
    focus instanceof HTMLElement && focus.dataset && focus.dataset.role
      ? { role: focus.dataset.role, id: focus.dataset.id }
      : null;

  renderProgress();
  renderFilters();
  renderList();
  renderStatus();

  els.alert.hidden = !state.error;
  if (state.error) els.alertText.textContent = state.error;

  if (focusInfo && focusInfo.id) {
    const selector = `[data-role="${focusInfo.role}"][data-id="${focusInfo.id}"]`;
    const restored = els.list.querySelector(selector);
    if (restored && restored !== document.activeElement) restored.focus();
  }
}

/* ------------------------------------------------------------------ */
/* Дії                                                                 */
/* ------------------------------------------------------------------ */

function setFilter(filter) {
  state.filter = filter;
  render();
}

async function load({ silent = false } = {}) {
  if (!silent) {
    state.loading = state.todos.length === 0;
    render();
  }

  try {
    const data = await api(API_TODOS);
    state.todos = sortTodos(data.todos ?? []);
    state.online = true;
    state.error = null;
  } catch (error) {
    state.online = false;
    state.error = 'Не вдалося завантажити завдання. Перевірте, чи запущений сервер.';
    if (!silent) console.error(error);
  } finally {
    state.loading = false;
    render();
  }
}

async function addTodo(rawTitle) {
  const title = String(rawTitle ?? '').trim().replace(/\s+/g, ' ');

  if (!title) {
    els.input.focus();
    return;
  }

  if (title.length > MAX_TITLE_LENGTH) {
    toast(`Назва не може бути довшою за ${MAX_TITLE_LENGTH} символів`, 'error');
    return;
  }

  els.submit.disabled = true;

  try {
    const data = await api(API_TODOS, {
      method: 'POST',
      body: JSON.stringify({ title })
    });

    state.todos = sortTodos([...state.todos, data.todo]);
    state.online = true;
    state.error = null;

    if (state.filter === 'completed') state.filter = 'all';

    els.input.value = '';
    render();
    els.input.focus();
  } catch (error) {
    toast(error.message || 'Не вдалося додати завдання', 'error');
    state.online = false;
    renderStatus();
  } finally {
    els.submit.disabled = false;
  }
}

async function toggleTodo(id, completed) {
  const todo = state.todos.find((item) => item.id === id);
  if (!todo) return;

  const previous = todo.completed;
  todo.completed = completed;
  state.todos = sortTodos(state.todos);
  render();

  try {
    const data = await api(`${API_TODOS}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ completed })
    });

    Object.assign(todo, data.todo);
    state.todos = sortTodos(state.todos);
    state.online = true;
    state.error = null;
    render();

    const stats = getStats();
    if (completed && stats.total > 0 && stats.active === 0) {
      toast('Усі завдання виконано! 🎉', 'success');
    }
  } catch (error) {
    todo.completed = previous;
    state.todos = sortTodos(state.todos);
    state.online = false;
    render();
    toast(error.message || 'Не вдалося оновити завдання', 'error');
  }
}

async function deleteTodo(id, li) {
  const index = state.todos.findIndex((item) => item.id === id);
  if (index === -1) return;

  const snapshot = state.todos.slice();

  if (li) {
    li.classList.add('is-leaving');
    await delay(160);
  }

  state.todos = state.todos.filter((item) => item.id !== id);
  seenIds.delete(id);
  render();

  try {
    await api(`${API_TODOS}/${id}`, { method: 'DELETE' });
    state.online = true;
    state.error = null;
    renderStatus();
    toast('Завдання видалено');
  } catch (error) {
    state.todos = snapshot;
    state.online = false;
    render();
    toast(error.message || 'Не вдалося видалити завдання', 'error');
  }
}

async function clearCompleted() {
  const removed = state.todos.filter((item) => item.completed).length;
  if (removed === 0) return;

  const snapshot = state.todos.slice();
  state.todos = state.todos.filter((item) => !item.completed);
  render();

  try {
    await api(`${API_TODOS}?filter=completed`, { method: 'DELETE' });
    state.online = true;
    state.error = null;
    render();
    toast(
      `Видалено ${removed} ${plural(removed, ['виконане завдання', 'виконані завдання', 'виконаних завдань'])}`
    );
  } catch (error) {
    state.todos = snapshot;
    state.online = false;
    render();
    toast(error.message || 'Не вдалося очистити список', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Редагування назви                                                   */
/* ------------------------------------------------------------------ */

function beginEdit(todo, titleEl) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'todo__edit';
  input.value = todo.title;
  input.maxLength = MAX_TITLE_LENGTH;
  input.setAttribute('aria-label', 'Нова назва завдання');

  titleEl.replaceWith(input);
  input.focus();
  input.select();

  let finished = false;

  const finish = async (save) => {
    if (finished) return;
    finished = true;

    const nextTitle = input.value.trim().replace(/\s+/g, ' ');
    const unchanged = nextTitle === todo.title;

    if (!save || !nextTitle || unchanged) {
      render();
      return;
    }

    const previous = todo.title;
    todo.title = nextTitle;
    render();

    try {
      const data = await api(`${API_TODOS}/${todo.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: nextTitle })
      });

      Object.assign(todo, data.todo);
      state.online = true;
      render();
      toast('Назву оновлено');
    } catch (error) {
      todo.title = previous;
      state.online = false;
      render();
      toast(error.message || 'Не вдалося змінити назву', 'error');
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });

  input.addEventListener('blur', () => finish(true));
}

/* ------------------------------------------------------------------ */
/* Ініціалізація                                                       */
/* ------------------------------------------------------------------ */

function bindEvents() {
  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    addTodo(els.input.value);
  });

  els.filters.addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (button) setFilter(button.dataset.filter);
  });

  els.clearCompleted.addEventListener('click', clearCompleted);

  els.alertRetry.addEventListener('click', () => {
    state.error = null;
    state.loading = true;
    render();
    load();
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const isTyping =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    if (event.key === '/' && !isTyping) {
      event.preventDefault();
      els.input.focus();
    }
  });

  // Повернення до вкладки — тихо перечитуємо дані, щоб не показувати застарілий стан
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !state.loading) {
      load({ silent: true });
    }
  });
}

function initHeader() {
  const today = new Date();
  const dateText = dateFormatter.format(today);
  els.today.textContent = `${greeting()} · ${dateText}`;
}

function init() {
  initTheme();
  initHeader();
  bindEvents();
  load();
}

init();
