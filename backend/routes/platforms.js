const express = require('express');
const { platformHandle } = require('../lib/validation');
const { createPlatformRequests, rateLimited, retryAfter, timedOut } = require('../lib/platform-requests');

const invalidResponse = () => Object.assign(new Error('Invalid platform response'), { status: 502 });
const notFound = () => Object.assign(new Error('User not found'), { status: 404 });
const day = seconds => {
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
};
function add(calendar, date) {
  if (date) calendar[date] = (calendar[date] || 0) + 1;
}

function fail(res, error, platform) {
  const upstream = error.response?.status;
  const missing = upstream === 404 || error.status === 404
    || (platform === 'Codeforces' && error.response?.data?.status === 'FAILED' && /not found/i.test(error.response.data.comment || ''));
  if (missing) return res.status(404).json({ error: `${platform} user not found.` });
  if (rateLimited(error)) {
    const retry = retryAfter(error) ?? (platform === 'Codeforces' ? 2 : undefined);
    if (retry !== undefined) res.set('Retry-After', String(retry));
    return res.status(429).json({ error: `${platform} request limit reached. Please try again later.` });
  }
  if (timedOut(error)) return res.status(504).json({ error: `${platform} took too long to respond. Please try again later.` });
  if (error.status === 503 && !error.isAxiosError) return res.status(503).json({ error: 'Platform requests are busy. Please try again shortly.' });
  res.status(502).json({ error: `${platform} is unavailable or returned an invalid response. Please try again later.` });
}

async function github(client, username) {
  const base = `https://api.github.com/users/${encodeURIComponent(username)}`;
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const { data } = await client.get(base, { headers });
  if (typeof data?.login !== 'string' || !Number.isInteger(data.public_repos) || data.public_repos < 0) throw invalidResponse();

  const profile = { login: data.login, public_repos: data.public_repos };
  for (const field of ['id', 'public_gists', 'followers', 'following', 'avatar_url', 'html_url', 'created_at', 'updated_at', 'type']) {
    if (typeof data[field] === 'number' || typeof data[field] === 'string') profile[field] = data[field];
  }

  const languageStats = Object.create(null);
  const submissionCalendar = {};
  async function languages() {
    for (let page = 1; page <= 20; page++) {
      const { data: repos } = await client.get(`${base}/repos`, { headers, params: { per_page: 100, page, type: 'owner' } });
      if (!Array.isArray(repos)) throw invalidResponse();
      for (const repo of repos) {
        if (typeof repo?.language === 'string' && repo.language) languageStats[repo.language] = (languageStats[repo.language] || 0) + 1;
      }
      if (page * 100 >= profile.public_repos || repos.length < 100) return;
    }
    return 'Repository languages are limited to the first 2,000 repositories.';
  }
  async function events() {
    // GitHub exposes a limited timeline of public events rather than a contribution calendar.
    for (let page = 1; page <= 3; page++) {
      const { data: recent } = await client.get(`${base}/events/public`, { headers, params: { per_page: 100, page } });
      if (!Array.isArray(recent)) throw invalidResponse();
      for (const event of recent) {
        const timestamp = Date.parse(event?.created_at);
        if (Number.isFinite(timestamp)) add(submissionCalendar, day(timestamp / 1000));
      }
      if (recent.length < 100) return;
    }
  }
  const issues = await Promise.all([
    profile.public_repos > 0 ? languages().catch(() => 'Repository language data is unavailable or incomplete.') : undefined,
    events().catch(() => 'Recent public event data is unavailable or incomplete.'),
  ]);
  return { profile, languageStats, submissionCalendar, warnings: issues.filter(Boolean),
    activityLabel: 'Up to 300 public events from the past 30 days, not a full contribution calendar.' };
}

async function leetcode(client, username, year) {
  const graphql = 'https://leetcode.com/graphql';
  const calendarRequest = client.post(graphql, {
    query: `query calendar($username: String!, $year: Int!) { matchedUser(username: $username) { userCalendar(year: $year) { submissionCalendar } } }`,
    variables: { username, year },
  }).catch(() => null);
  const response = await client.post(graphql, {
    query: `query profile($username: String!) {
      matchedUser(username: $username) {
        profile { ranking reputation }
        contributions { points }
        submitStatsGlobal { acSubmissionNum { difficulty count } }
      }
      userContestRanking(username: $username) { rating globalRanking attendedContestsCount topPercentage }
      userContestRankingHistory(username: $username) { attended rating contest { title startTime } }
    }`,
    variables: { username },
  });
  const data = response.data?.data;
  const errors = Array.isArray(response.data?.errors) ? response.data.errors : [];
  if (!data || !Object.hasOwn(data, 'matchedUser')) throw invalidResponse();
  if (!data.matchedUser) {
    if (!errors.length || errors.some(error => /not (exist|found)|does not exist/i.test(error?.message || ''))) throw notFound();
    throw invalidResponse();
  }
  const user = data.matchedUser;
  const counts = user.submitStatsGlobal?.acSubmissionNum;
  const count = difficulty => {
    const item = Array.isArray(counts) && counts.find(item => item?.difficulty === difficulty && Number.isInteger(item.count) && item.count >= 0);
    return item ? item.count : null;
  };
  const warnings = errors.length ? ['Some LeetCode fields could not be loaded.'] : [];
  if (['All', 'Easy', 'Medium', 'Hard'].some(difficulty => count(difficulty) === null)) warnings.push('Some LeetCode solve counts are unavailable.');
  const calendarResult = await calendarRequest;
  let submissionCalendar = {};
  try {
    const calendar = calendarResult?.data?.data?.matchedUser?.userCalendar?.submissionCalendar;
    const parsed = typeof calendar === 'string' ? JSON.parse(calendar) : calendar;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidResponse();
    submissionCalendar = Object.fromEntries(Object.entries(parsed).filter(([timestamp, value]) => /^\d{1,12}$/.test(timestamp) && Number.isInteger(value) && value >= 0));
  } catch {
    warnings.push('LeetCode calendar is private or unavailable.');
  }
  const contestRanking = data.userContestRanking && Object.fromEntries(
    ['rating', 'globalRanking', 'attendedContestsCount', 'topPercentage'].map(key => [key, numberOrNull(data.userContestRanking[key])]),
  );
  const contestHistory = Array.isArray(data.userContestRankingHistory) ? data.userContestRankingHistory
    .filter(item => item?.attended && Number.isFinite(item.rating) && Number.isFinite(item.contest?.startTime))
    .map(item => ({ attended: true, rating: item.rating, contest: { title: typeof item.contest.title === 'string' ? item.contest.title : null, startTime: item.contest.startTime } })) : [];
  return { profile: {
    ranking: numberOrNull(user.profile?.ranking), totalSolved: count('All'), easySolved: count('Easy'), mediumSolved: count('Medium'), hardSolved: count('Hard'),
    acceptanceRate: null, contributionPoints: numberOrNull(user.contributions?.points), reputation: numberOrNull(user.profile?.reputation),
    submissionCalendar, contestRanking: contestRanking || null, contestHistory,
  }, warnings };
}

const numberOrNull = value => Number.isFinite(value) ? value : null;
function cfResult(response) {
  const payload = response.data;
  if (payload?.status === 'OK' && Array.isArray(payload.result)) return payload.result;
  if (/not found/i.test(payload?.comment || '')) throw notFound();
  if (/call limit exceeded/i.test(payload?.comment || '')) throw Object.assign(new Error('Codeforces call limit exceeded.'), { status: 429 });
  throw invalidResponse();
}

async function codeforces(client, username) {
  const get = async (method, params) => cfResult(await client.get(`https://codeforces.com/api/${method}`, { params }));
  const [account] = await get('user.info', { handles: username });
  if (typeof account?.handle !== 'string') throw invalidResponse();
  const profile = { handle: account.handle };
  for (const field of ['rating', 'maxRating', 'contribution', 'friendOfCount', 'lastOnlineTimeSeconds', 'registrationTimeSeconds']) {
    if (Number.isFinite(account[field])) profile[field] = account[field];
  }
  for (const field of ['rank', 'maxRank', 'avatar', 'titlePhoto']) {
    if (typeof account[field] === 'string') profile[field] = account[field];
  }
  const warnings = [];
  let ratingHistory = [];
  try {
    ratingHistory = (await get('user.rating', { handle: username }))
      .filter(item => Number.isFinite(item?.newRating) && Number.isFinite(item.ratingUpdateTimeSeconds))
      .map(item => ({ contestName: typeof item.contestName === 'string' ? item.contestName : null, rating: item.newRating, rank: numberOrNull(item.rank), date: day(item.ratingUpdateTimeSeconds) }));
  } catch {
    warnings.push('Codeforces rating history is unavailable.');
  }
  const submissionCalendar = {};
  let totalSolved = null;
  const solved = new Set();
  try {
    for (let page = 0; page < 10; page++) {
      const submissions = await get('user.status', { handle: username, from: page * 1000 + 1, count: 1000 });
      for (const submission of submissions) {
        if (Number.isFinite(submission?.creationTimeSeconds)) add(submissionCalendar, day(submission.creationTimeSeconds));
        const problem = submission?.problem;
        if (submission?.verdict === 'OK' && problem?.index && (problem.contestId != null || problem.problemsetName)) solved.add(`${problem.contestId ?? problem.problemsetName}:${problem.index}`);
      }
      if (submissions.length < 1000) { totalSolved = solved.size; break; }
    }
    if (totalSolved === null) warnings.push('Submission history is limited to 10,000 records; total solved is unavailable.');
  } catch {
    warnings.push('Codeforces submissions are unavailable or incomplete.');
  }
  return { profile: { ...profile, submissionCalendar, totalSolved, ratingHistory }, warnings };
}

function createPlatformRouter(options) {
  const router = express.Router();
  const query = createPlatformRequests(options);
  for (const [platform, label, load] of [
    ['github', 'GitHub', github], ['leetcode', 'LeetCode', leetcode], ['codeforces', 'Codeforces', codeforces],
  ]) {
    router.post(`/${platform}`, async (req, res, next) => {
      let username;
      try { username = platformHandle(platform, req.body.username); } catch (error) { return next(error); }
      const currentYear = new Date().getUTCFullYear();
      let year;
      if (platform === 'leetcode') {
        const value = req.body.year === undefined ? currentYear : req.body.year;
        year = typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : value;
        if (!Number.isInteger(year) || year < 2000 || year > currentYear) return res.status(400).json({ error: 'Invalid calendar year.' });
      }
      try {
        await query(res, platform, username, year, client => load(client, username, year));
      } catch (error) {
        if (!res.destroyed) fail(res, error, label);
      }
    });
  }
  router.post('/codechef', (req, res) => {
    platformHandle('codechef', req.body.username);
    res.status(503).json({ error: 'CodeChef statistics are unavailable because a supported provider is not configured.', code: 'PLATFORM_UNAVAILABLE' });
  });
  return router;
}

module.exports = { createPlatformRouter };
