const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const MongoStore = require('connect-mongo');
const { MemoryStore } = require('express-session');
const { spawn } = require('child_process');
const path = require('path');
const { createApp } = require('../app');
const User = require('../models/User');
const { resolveGithubUser } = require('../lib/oauth');
process.env.SESSION_SECRET = 'codershub-regression-secret-not-for-production';
let mongo, server, base, store;
before(async () => {
  // This suite never loads .env or uses the configured database.
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { dbName: 'codershub_regression' });
  await User.init();
  store = MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'sessions' });
  server = createApp({ store }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
}, { timeout: 120000 });
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});
async function request(path, body, cookie, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers };
}
const account = { name: 'Alice', email: 'alice@example.test', profile: 'alice', password: 'secure-password', github: 'octocat' };
test('HTTP validation, auth and real database workflows', async t => {
  await t.test('rejects invalid bodies and handles before making platform requests', async () => {
    for (const route of ['/github', '/leetcode', '/codeforces', '/codechef', '/user']) {
      assert.equal((await request(route, {})).status, 400);
      assert.equal((await request(route, { username: { $ne: null }, profile: [] })).status, 400);
      assert.equal((await request(route, { username: 'foo?token=bad', profile: '../admin' })).status, 400);
    }
    assert.equal((await request('/leetcode', { username: 'valid', year: 1999 })).status, 400);
    const cross = await fetch(base + '/auth/logout', { method: 'POST', headers: { Origin: 'https://untrusted.example' } });
    assert.equal(cross.status, 403);
    const malformed = await fetch(base + '/user', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(malformed.status, 400);
    assert.equal((await fetch(base + '/user', { method: 'POST', body: 'profile=alice' })).status, 415);
  });
  let cookie;
  await t.test('registration validates, hashes passwords, normalizes handles and persists a private session', async () => {
    assert.equal((await request('/auth/register', { ...account, password: 'short' })).status, 400);
    assert.equal((await request('/auth/register', { ...account, password: 'abcdefghijk' })).status, 400);
    assert.equal((await request('/auth/register', { ...account, password: 'a'.repeat(73) })).status, 400);
    const response = await request('/auth/register', { ...account, email: ' ALICE@EXAMPLE.TEST ', profile: ' Alice ' });
    assert.equal(response.status, 201);
    assert.equal(response.data.user.profile, 'alice');
    assert.equal(response.data.user.password, undefined);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    cookie = response.cookie;
    const saved = await User.findOne({ profile: 'alice' }).select('+password');
    assert.match(saved.password, /^\$2/);
    assert.notEqual(saved.password, account.password);
    assert.equal((await request('/auth/me', undefined, cookie)).data.user.email, account.email);
    assert.equal((await request('/auth/register', account)).status, 409);
    assert.ok(await mongoose.connection.collection('sessions').findOne({}));
  });
  await t.test('public directory and profile omit private fields', async () => {
    for (const result of [(await request('/user', { profile: 'ALICE' })).data, (await request('/users')).data[0]]) {
      for (const field of ['_id', 'password', 'email', 'bookmarks', 'githubId']) assert.equal(result[field], undefined);
      assert.equal(result.profile, 'alice');
    }
  });
  await t.test('login rejects invalid credentials and rotates sessions', async () => {
    assert.equal((await request('/auth/login', { loginId: 'alice', password: 'wrong' })).status, 401);
    const response = await request('/auth/login', { loginId: ' ALICE ', password: account.password }, cookie);
    assert.equal(response.status, 200);
    assert.notEqual(response.cookie, cookie);
    assert.equal((await request('/auth/me', undefined, cookie)).status, 401);
    cookie = response.cookie;
    await User.create({ name: 'Legacy Developer', profile: 'legacy', email: 'legacy@example.test', password: await bcrypt.hash('legacy', 10) });
    assert.equal((await request('/auth/login', { loginId: 'legacy', password: 'legacy' })).status, 200);
  });
  await t.test('authorization and profile update allow clearing handles without changing ownership', async () => {
    assert.equal((await request('/user/update', { name: 'intruder' })).status, 401);
    assert.equal((await request('/user/update', { github: {} }, cookie)).status, 400);
    const response = await request('/user/update', { github: '', name: 'Alice Updated', profile: 'stolen', email: 'stolen@example.test' }, cookie);
    assert.equal(response.status, 200);
    assert.equal(response.data.user.github, '');
    assert.equal(response.data.user.profile, 'alice');
    assert.equal(response.data.user.email, account.email);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
  await t.test('bookmarks normalize, validate existence and toggle atomically', async () => {
    await request('/auth/register', { ...account, profile: 'bob', email: 'bob@example.test' });
    assert.equal((await request('/user/bookmark', { targetProfile: 'missing' }, cookie)).status, 404);
    assert.deepEqual((await request('/user/bookmark', { targetProfile: ' BOB ' }, cookie)).data.bookmarks, ['bob']);
    assert.deepEqual((await request('/user/bookmark', { targetProfile: 'bob' }, cookie)).data.bookmarks, []);
    await Promise.all([request('/user/bookmark', { targetProfile: 'bob' }, cookie), request('/user/bookmark', { targetProfile: 'bob' }, cookie)]);
    assert.deepEqual((await request('/auth/me', undefined, cookie)).data.user.bookmarks, []);
  });
  await t.test('OAuth identity is stable and does not link arbitrary public handles or conflicting emails', async () => {
    const oauth = await resolveGithubUser({ id: '123', username: 'octocat' });
    assert.notEqual(oauth.profile, 'alice');
    assert.equal((await resolveGithubUser({ id: '123', username: 'renamed' }))._id.toString(), oauth._id.toString());
    await assert.rejects(resolveGithubUser({ id: '456', username: 'another' }, account.email), { status: 409 });
    assert.equal((await request('/auth/login', { loginId: oauth.profile, password: 'wrong' })).status, 401);
    assert.equal((await request('/auth/github')).status, 503);
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => resolveGithubUser({ id: '999', username: 'same-account' })));
    assert.equal(new Set(concurrent.map(user => String(user._id))).size, 1);
    assert.equal(await User.countDocuments({ githubId: '999' }), 1);
  });
  await t.test('session survives an app restart through MongoDB and logout destroys it', async () => {
    await new Promise(resolve => server.close(resolve));
    server = createApp({ store }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
    assert.equal((await request('/auth/me', undefined, cookie)).status, 200);
    assert.equal((await request('/auth/logout', {}, cookie)).status, 200);
    assert.equal((await request('/auth/me', undefined, cookie)).status, 401);
  });
  await t.test('database outage is an immediate 503; guest sessions and platform validation still work', async () => {
    const degraded = createApp({ databaseReady: () => false }).listen(0, '127.0.0.1');
    await new Promise(resolve => degraded.once('listening', resolve));
    const url = `http://127.0.0.1:${degraded.address().port}/api`;
    try {
      assert.equal((await fetch(url + '/health')).status, 503);
      assert.equal((await fetch(url + '/users')).status, 503);
      assert.equal((await fetch(url + '/auth/me')).status, 401);
    } finally { await new Promise(resolve => degraded.close(resolve)); }
  });
  await t.test('production backend entrypoint starts, connects, serves health and shuts down', async () => {
    const child = spawn(process.execPath, [path.join(__dirname, '../index.js')], { env: { ...process.env, MONGO_URI: mongo.getUri('codershub_regression'), PORT: '0', NODE_ENV: 'production', FRONTEND_URL: 'https://frontend.example' }, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('Backend startup timed out')), 10000);
        child.on('error', reject);
        child.stdout.on('data', chunk => { output += chunk; const match = output.match(/"event":"listening","port":(\d+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
        child.once('exit', code => { clearTimeout(timer); reject(new Error(`Backend exited during startup: ${code}`)); });
      });
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).database, 'connected');
    } finally {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
  });
  await t.test('startup failures exit promptly without leaving MongoDB sockets alive', async () => {
    for (const [secret, port, message] of [
      ['short', '0', /SESSION_SECRET/],
      [process.env.SESSION_SECRET, String(server.address().port), /EADDRINUSE/],
    ]) {
      const child = spawn(process.execPath, [path.join(__dirname, '../index.js')], {
        env: { ...process.env, MONGO_URI: mongo.getUri('codershub_regression'), NODE_ENV: 'production', SESSION_SECRET: secret, FRONTEND_URL: 'https://frontend.example', PORT: port },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stderr.on('data', chunk => { output += chunk; });
      const exited = new Promise(resolve => child.once('exit', code => resolve({ code })));
      let timer;
      const result = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]);
      clearTimeout(timer);
      if (!result) { child.kill('SIGKILL'); await exited; }
      assert.ok(result, 'Invalid production configuration must exit, without leaving MongoDB sockets alive');
      assert.equal(result.code, 1);
      assert.match(output, message);
    }
  });
  await t.test('production sessions set secure cookies behind the hosting proxy and enforce the configured origin', async () => {
    const saved = { NODE_ENV: process.env.NODE_ENV, FRONTEND_URL: process.env.FRONTEND_URL };
    let productionServer;
    try {
      process.env.NODE_ENV = 'production';
      process.env.FRONTEND_URL = 'https://frontend.example';
      const productionStore = MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name });
      await productionStore.collectionP;
      productionServer = createApp({ store: productionStore }).listen(0, '127.0.0.1');
      await new Promise(resolve => productionServer.once('listening', resolve));
      const url = `http://127.0.0.1:${productionServer.address().port}/api`;
      const response = await fetch(url + '/auth/login', { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: 'https://frontend.example', 'X-Forwarded-Proto': 'https',
      }, body: JSON.stringify({ loginId: 'alice', password: account.password }) });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('set-cookie'), /; Secure/);
      assert.match(response.headers.get('set-cookie'), /; HttpOnly/);
      assert.match(response.headers.get('set-cookie'), /; SameSite=None/);
      assert.equal(response.headers.get('access-control-allow-origin'), 'https://frontend.example');
      assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
      const preflight = await fetch(url + '/auth/login', { method: 'OPTIONS', headers: { Origin: 'https://frontend.example', 'Access-Control-Request-Method': 'POST' } });
      assert.equal(preflight.status, 204);
      assert.equal((await fetch(url + '/auth/logout', { method: 'POST', headers: { Origin: 'https://untrusted.example' } })).status, 403);
    } finally {
      if (productionServer) await new Promise(resolve => productionServer.close(resolve));
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
  await t.test('production refuses weak secrets and nonpersistent sessions', () => {
    const original = process.env.NODE_ENV;
    const secret = process.env.SESSION_SECRET;
    const frontend = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'https://frontend.example';
    process.env.NODE_ENV = 'production';
    try {
      process.env.SESSION_SECRET = 'short';
      assert.throws(() => createApp(), /SESSION_SECRET/);
      process.env.SESSION_SECRET = secret;
      assert.throws(() => createApp(), /persistent session store/);
    } finally {
      if (original === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = original;
      process.env.SESSION_SECRET = secret;
      if (frontend === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = frontend;
    }
  });

  await t.test('session storage failures affect private routes while public routes stay available', async () => {
    const brokenStore = new MemoryStore();
    brokenStore.set = (_id, _session, callback) => callback(new Error('test-only private storage detail'));
    const isolated = createApp({ store: brokenStore }).listen(0, '127.0.0.1');
    await new Promise(resolve => isolated.once('listening', resolve));
    const url = `http://127.0.0.1:${isolated.address().port}/api`;
    try {
      const login = await fetch(`${url}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ loginId: 'alice', password: account.password }),
      });
      assert.equal(login.status, 503);
      assert.equal(login.headers.get('set-cookie'), null);
      assert.doesNotMatch(await login.text(), /private storage detail/);
      assert.equal((await fetch(`${url}/live`, { headers: { Cookie: cookie } })).status, 200);
      assert.equal((await fetch(`${url}/users`, { headers: { Cookie: cookie } })).status, 200);
      const response = await fetch(`${url}/auth/logout`, { method: 'POST', headers: { Cookie: cookie }, body: 'untrusted' });
      assert.equal(response.status, 415);
    } finally { await new Promise(resolve => isolated.close(resolve)); }
  });

  await t.test('an authenticated cookie expires at seven days even if its MongoDB record still exists', async () => {
    const login = await request('/auth/login', { loginId: 'alice', password: account.password });
    assert.equal(login.status, 200);
    assert.ok(login.cookie);
    const sid = decodeURIComponent(login.cookie.split('=')[1]).slice(2).split('.')[0];
    const sessions = mongoose.connection.collection('sessions');
    const record = await sessions.findOne({ _id: sid });
    const stored = JSON.parse(record.session);
    stored.authenticatedAt -= 8 * 24 * 60 * 60 * 1000;
    await sessions.updateOne({ _id: sid }, { $set: { session: JSON.stringify(stored) } });
    const response = await request('/auth/me', undefined, login.cookie);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
    assert.equal(await sessions.findOne({ _id: sid }), null);
  });

  await t.test('the GitHub OAuth callback requires the initiating session state', async t => {
    const keys = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'];
    const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    process.env.GITHUB_CLIENT_ID = 'oauth-state-test';
    process.env.GITHUB_CLIENT_SECRET = 'local-test-placeholder';
    const exchange = t.mock.method(require('oauth').OAuth2.prototype, 'getOAuthAccessToken', (...args) => args.at(-1)(new Error('Unexpected token exchange')));
    const oauthServer = createApp({ store }).listen(0, '127.0.0.1');
    await new Promise(resolve => oauthServer.once('listening', resolve));
    const url = `http://127.0.0.1:${oauthServer.address().port}/api/auth/github`;
    try {
      const start = await fetch(url, { redirect: 'manual' });
      assert.equal(start.status, 302);
      const redirect = new URL(start.headers.get('location'));
      assert.equal(redirect.hostname, 'github.com');
      assert.ok(redirect.searchParams.get('state'));
      const stateCookie = start.headers.get('set-cookie').split(';')[0];
      const callback = await fetch(`${url}/callback?code=fixture`, { redirect: 'manual', headers: { Cookie: stateCookie } });
      assert.match(callback.headers.get('location'), /\/login\?oauth=failed$/);
      assert.equal(exchange.mock.callCount(), 0);
      await Promise.all([start.text(), callback.text()]);
    } finally {
      await new Promise(resolve => oauthServer.close(resolve));
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  await t.test('failed password requests are throttled independently of public profiles', async () => {
    for (let attempt = 0; attempt < 15; attempt++) {
      assert.equal((await request('/auth/login', { loginId: 'does-not-exist', password: 'incorrect' })).status, 401);
    }
    const limited = await request('/auth/login', { loginId: 'alice', password: account.password });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await request('/users')).status, 200);
  });

});
