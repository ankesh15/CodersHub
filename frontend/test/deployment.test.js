import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apiDestination } from '../vite.config.js';

const apiBase = env => apiDestination(env, true);

test('production requires an explicit API destination, while local development uses the proxy', () => {
  assert.throws(() => apiBase({}), /VITE_API_BASE_URL/);
  assert.equal(apiDestination({}, false), '/api');
  assert.equal(apiDestination({ VITE_API_BASE_URL: 'http://localhost:5000/api' }, false), 'http://localhost:5000/api');
  assert.equal(apiBase({ VITE_API_BASE_URL: '/api/' }), '/api');
});
test('API configuration normalizes legacy URLs and rejects unusable destinations', () => {
  assert.equal(apiBase({ VITE_API_URL: 'https://backend.example/api/' }), 'https://backend.example/api');
  assert.equal(apiBase({ VITE_API_URL: 'https://backend.example/' }), 'https://backend.example/api');
  assert.equal(apiBase({ VITE_API_BASE_URL: ' https://backend.example/api/ ' }), 'https://backend.example/api');
  for (const value of ['backend.example/api', 'javascript:alert(1)', 'http://backend.example/api', 'https://backend.example/not-api', 'https://user:password@backend.example/api', 'https://backend.example/api?token=secret', 'https://backend.example/api#fragment', '/']) {
    assert.throws(() => apiBase({ VITE_API_BASE_URL: value }), /API/);
  }
});
test('Vercel serves assets before SPA fallback, including direct links to dotted handles', () => {
  const { routes } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  assert.equal(routes[1].handle, 'filesystem');
  const fallback = routes.at(-1);
  for (const path of ['/dashboard', '/result/alice.dev', '/result/alice-dev', '/login']) {
    assert.match(path, new RegExp(`^(?:${fallback.src})$`));
    assert.equal(fallback.dest, '/index.html');
  }
});

test('static responses apply security headers before assets and SPA routing', () => {
  const { routes } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url)));
  const [security] = routes;
  assert.equal(security.continue, true);
  assert.equal(security.headers['X-Content-Type-Options'], 'nosniff');
  assert.match(security.headers['Content-Security-Policy'], /script-src 'self';/);
  assert.match(security.headers['Content-Security-Policy'], /frame-ancestors 'none';/);
});
