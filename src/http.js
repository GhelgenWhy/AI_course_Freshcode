'use strict';

/**
 * Дрібні HTTP-утиліти, які використовують і роутер API, і статичний сервер.
 */

const MAX_BODY_BYTES = 100 * 1024; // 100 КБ — цього достатньо для назви завдання

class HttpError extends Error {
  /**
   * @param {number} status HTTP-статус
   * @param {string} message повідомлення для клієнта
   * @param {Record<string, unknown>} [details] додаткові поля відповіді
   */
  constructor(status, message, details) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.expose = status < 500;
    this.details = details;
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  if (res.writableEnded) return;

  const body = JSON.stringify(payload ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

/**
 * Читає тіло запиту та парсить його як JSON.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;

      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Тіло запиту завелике (максимум 100 КБ)'));
        req.destroy();
        return;
      }

      chunks.push(chunk);
    });

    req.on('error', (error) => reject(error));

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();

      if (!raw) {
        resolve({});
        return;
      }

      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'Тіло запиту має бути JSON-обʼєктом'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Некоректний JSON у тілі запиту'));
      }
    });
  });
}

module.exports = { HttpError, sendJson, readJsonBody, MAX_BODY_BYTES };
