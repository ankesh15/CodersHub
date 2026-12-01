const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { createApp } = require('../app');

test('platform HTTP contracts handle real provider shapes, partial results and upstream failures', async t => {
  let get, post;
  const calls = [];
  const replacement = t.mock.method(axios, 'create', () => ({
    get: async (url, options) => { calls.push({ url, options }); return get(url, options); },
    post: async (url, body) => { calls.push({ url, body }); return post(url, body); },
  }));
  const server = createApp({ databaseReady: () => false, platformOptions: { codeforcesIntervalMs: 0 } }).listen(0, '127.0.0.1');
  replacement.mock.restore();
  await new Promise(resolve => server.once('listening', resolve));
  async function request(platform, username = 'tourist') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${platform}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }),
    });
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  try {
    await t.test('GitHub follows repository pages and counts public events without inventing commits', async () => {
      get = async (url, options) => {
        if (url.endsWith('/repos')) return { data: Array.from({ length: options.params.page === 1 ? 100 : 1 }, () => ({ language: 'JavaScript' })) };
        if (url.endsWith('/events/public')) return { data: [{ created_at: '2026-01-01T12:00:00Z' }, { created_at: 'invalid' }] };
        return { data: { login: 'tourist', public_repos: 101, email: 'private@example.test', private_gists: 10, plan: { name: 'private' } } };
      };
      const { status, data } = await request('github');
      assert.equal(status, 200);
      assert.deepEqual(data.languageStats, { JavaScript: 101 });
      assert.deepEqual(data.profile, { login: 'tourist', public_repos: 101 });
      assert.deepEqual(data.submissionCalendar, { '2026-01-01': 1 });
      assert.match(data.activityLabel, /not a full contribution calendar/);
      assert.ok(calls.some(call => call.options?.params?.page === 2));
    });
    await t.test('LeetCode retains public solves when the separate calendar query fails', async () => {
      post = async (_url, body) => {
        if (body.query.includes('query calendar')) throw new Error('Calendar unavailable');
        return { data: { data: { matchedUser: { submitStatsGlobal: { acSubmissionNum: [
          { difficulty: 'All', count: 6 }, { difficulty: 'Easy', count: 1 }, { difficulty: 'Medium', count: 2 }, { difficulty: 'Hard', count: 3 },
        ] } }, userContestRankingHistory: [{ attended: true, rating: 1500, contest: { startTime: 1704067200 } }, { attended: false }] } } };
      };
      const { status, data } = await request('leetcode');
      assert.equal(status, 200);
      assert.equal(data.profile.totalSolved, 6);
      assert.equal(data.profile.contestHistory.length, 1);
      assert.deepEqual(data.profile.submissionCalendar, {});
      assert.match(data.warnings[0], /calendar/);
    });
    await t.test('Codeforces deduplicates accepted problems and keeps failed submissions out of solved totals', async () => {
      get = async url => ({ data: { status: 'OK', result: url.endsWith('user.info') ? [{ handle: 'tourist', rating: 3600, email: 'private@example.test', firstName: 'Private' }] : url.endsWith('user.rating') ? [
        { newRating: 1600, ratingUpdateTimeSeconds: 1704067200, contestName: 'Round' },
      ] : [
        { verdict: 'OK', problem: { contestId: 1, index: 'A' }, creationTimeSeconds: 1704067200 },
        { verdict: 'OK', problem: { contestId: 1, index: 'A' }, creationTimeSeconds: 1704067200 },
        { verdict: 'WRONG_ANSWER', problem: { contestId: 1, index: 'B' }, creationTimeSeconds: 1704067200 },
      ] } });
      const { status, data } = await request('codeforces');
      assert.equal(status, 200);
      assert.equal(data.profile.totalSolved, 1);
      assert.equal(data.profile.rating, 3600);
      assert.equal(data.profile.email, undefined);
      assert.equal(data.profile.firstName, undefined);
      assert.equal(data.profile.submissionCalendar['2024-01-01'], 3);
      assert.equal(data.profile.ratingHistory[0].rating, 1600);
    });
    await t.test('upstream errors become explicit API errors and invalid handles never reach providers', async () => {
      for (const [upstream, expected] of [[404, 404], [429, 429], [403, 502], [500, 502]]) {
        get = async () => { throw { isAxiosError: true, response: { status: upstream, headers: upstream === 429 ? { 'retry-after': '23' } : {} } }; };
        const before = calls.length;
        const result = await request('github');
        assert.equal(result.status, expected);
        assert.equal(calls.length - before, upstream === 500 ? 2 : 1);
        if (upstream === 429) assert.equal(result.headers.get('retry-after'), '23');
      }
      get = async () => { throw { isAxiosError: true, code: 'ECONNABORTED' }; };
      assert.equal((await request('github')).status, 504);
      get = async () => ({ data: { status: 'FAILED', comment: 'Call limit exceeded' } });
      const limited = await request('codeforces');
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get('retry-after'), '2');
      const before = calls.length;
      assert.equal((await request('github', '../admin?token=bad')).status, 400);
      assert.equal((await request('github', 'foo.bar')).status, 400);
      const unavailable = await request('codechef');
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.data.code, 'PLATFORM_UNAVAILABLE');
      assert.equal(unavailable.data.profile, undefined);
      assert.equal(calls.length, before);
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('simultaneous platform requests share work and cancel only after the last client leaves', async t => {
  const upstream = [];
  t.mock.method(axios, 'create', () => ({
    get(url, { signal }) {
      if (url.endsWith('/events/public')) return Promise.resolve({ data: [] });
      return new Promise((resolve, reject) => {
        const task = { signal, respond: () => resolve({ data: { login: 'octocat', public_repos: 0 } }) };
        upstream.push(task);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  }));
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const request = (username, signal) => fetch(`http://127.0.0.1:${server.address().port}/api/github`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }), signal,
  });
  async function until(predicate) {
    for (let tries = 0; tries < 100; tries++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Timed out waiting for the test request');
  }
  try {
    const first = new AbortController();
    const one = request('octocat', first.signal).catch(error => error);
    await until(() => upstream.length === 1);
    const two = request('OCTOCAT');
    await new Promise(resolve => setTimeout(resolve, 30));
    first.abort();
    assert.equal((await one).name, 'AbortError');
    assert.equal(upstream[0].signal.aborted, false);
    upstream[0].respond();
    assert.equal((await two).status, 200);
    assert.equal(upstream.length, 1);

    const last = new AbortController();
    const stopped = request('another', last.signal).catch(error => error);
    await until(() => upstream.length === 2);
    last.abort();
    assert.equal((await stopped).name, 'AbortError');
    await until(() => upstream[1].signal.aborted);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
