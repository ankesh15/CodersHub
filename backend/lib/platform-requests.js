const axios = require('axios');
const { setTimeout: delay } = require('node:timers/promises');

function rateLimited(error) {
  const response = error.response;
  return error.status === 429 || response?.status === 429
    || /call limit exceeded/i.test(response?.data?.comment || '')
    || (response?.status === 403 && (response.headers?.['x-ratelimit-remaining'] === '0'
      || response.headers?.['retry-after'] !== undefined || /rate limit/i.test(response.data?.message || '')));
}

function retryAfter(error) {
  const headers = error.response?.headers;
  const value = headers?.['retry-after'];
  if (typeof value === 'string' && /^\d{1,8}$/.test(value)) return Number(value);
  const reset = value ? Date.parse(value) : Number(headers?.['x-ratelimit-reset']) * 1000;
  if (Number.isFinite(reset)) return Math.max(1, Math.ceil((reset - Date.now()) / 1000));
}

const timedOut = error => ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code) || error.name === 'TimeoutError';

function createPlatformRequests({ deadlineMs = 28000, codeforcesIntervalMs = 2000 } = {}) {
  const client = axios.create({ timeout: 5000, maxContentLength: 10 * 1024 * 1024, maxRedirects: 0 });
  const pending = new Map();
  let nextCodeforcesRequest = 0;

  async function read(platform, signal, method, url, body, options) {
    for (let attempt = 0; ; attempt++) {
      if (platform === 'codeforces') {
        while (nextCodeforcesRequest > Date.now()) {
          await delay(nextCodeforcesRequest - Date.now(), undefined, { signal });
        }
        signal.throwIfAborted();
        nextCodeforcesRequest = Date.now() + codeforcesIntervalMs;
      }
      signal.throwIfAborted();
      try {
        return await (method === 'get' ? client.get(url, { ...options, signal }) : client.post(url, body, { ...options, signal }));
      } catch (error) {
        signal.throwIfAborted();
        const transient = [500, 502, 503, 504].includes(error.response?.status)
          || ['ECONNRESET', 'EAI_AGAIN', 'ECONNREFUSED'].includes(error.code) || timedOut(error);
        if (attempt >= 1 || !transient || rateLimited(error)) throw error;
        await delay(250 + Math.floor(Math.random() * 150), undefined, { signal });
      }
    }
  }

  return async function query(res, platform, username, year, load) {
    const key = `${platform}:${username}:${year ?? ''}`;
    let entry = pending.get(key);
    if (!entry) {
      if (pending.size >= 64) throw Object.assign(new Error('Platform request capacity reached.'), { status: 503 });
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(deadlineMs)]);
      entry = { controller, subscribers: 0 };
      const request = (method, url, body, options) => read(platform, signal, method, url, body, options).catch(error => {
        signal.throwIfAborted();
        throw error;
      });
      entry.result = Promise.resolve().then(() => load({
        get: (url, options) => request('get', url, undefined, options),
        post: (url, body) => request('post', url, body),
      })).finally(() => {
        if (pending.get(key) === entry) pending.delete(key);
        controller.abort();
      });
      pending.set(key, entry);
    }
    entry.subscribers++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      res.off('close', release);
      if (--entry.subscribers === 0 && pending.get(key) === entry) {
        pending.delete(key);
        entry.controller.abort();
      }
    };
    res.once('close', release);
    try {
      const result = await entry.result;
      if (!res.destroyed) res.json(result);
    } finally {
      release();
    }
  };
}

module.exports = { createPlatformRequests, rateLimited, retryAfter, timedOut };
