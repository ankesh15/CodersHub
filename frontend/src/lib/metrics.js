export function calendarValues(calendar = {}) {
  if (!calendar || typeof calendar !== 'object' || Array.isArray(calendar)) return [];
  return Object.entries(calendar).flatMap(([key, value]) => {
    const date = /^\d+$/.test(key) ? new Date(Number(key) * 1000) : new Date(`${key.replaceAll('/', '-')}T00:00:00Z`);
    const count = Number(value);
    return Number.isFinite(date.getTime()) && Number.isFinite(count) && count >= 0
      ? [{ date: date.toISOString().slice(0, 10), count }] : [];
  });
}
export function ratingChartData(leetcode, codeforces) {
  const dates = new Map();
  const put = (date, key, rating) => {
    if (!date || !Number.isFinite(Date.parse(date)) || !Number.isFinite(rating)) return;
    dates.set(date, { ...dates.get(date), date, [key]: Math.round(rating) });
  };
  for (const item of leetcode?.contestHistory || []) {
    const timestamp = item.contest?.startTime;
    if (Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp * 1000).getTime())) put(new Date(timestamp * 1000).toISOString().slice(0, 10), 'LeetCode', item.rating);
  }
  for (const item of codeforces?.ratingHistory || []) put(item.date, 'Codeforces', item.rating);
  return [...dates.values()].sort((a, b) => a.date.localeCompare(b.date));
}
export function earnedBadgeIds(leetcode, codeforces, github) {
  const result = ['welcome'];
  if (leetcode?.totalSolved >= 100 || codeforces?.totalSolved >= 100) result.push('century');
  if (calendarValues(github?.submissionCalendar).reduce((sum, item) => sum + item.count, 0) >= 15) result.push('git_star');
  if (Object.keys(github?.languageStats || {}).length >= 3) result.push('polyglot');
  if (codeforces?.rating > 0) result.push('cf_competitor');
  return result;
}
const achievements = {
  welcome: { title: 'CodersHub Member', desc: 'Created a CodersHub developer profile.', color: 'bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-500/20' },
  century: { title: 'Century Solver', desc: 'Solved at least 100 problems on a coding platform.', color: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20' },
  git_star: { title: 'Consistent Git', desc: 'Logged at least 15 recent public events on GitHub.', color: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20' },
  polyglot: { title: 'Polyglot Coder', desc: 'Has public repositories in at least three languages on GitHub.', color: 'bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20' },
  cf_competitor: { title: 'Active CP Competitor', desc: 'Has a Codeforces contest rating.', color: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20' },
};
export function earnedAchievements(leetcode, codeforces, github) {
  return earnedBadgeIds(leetcode, codeforces, github).map(id => ({ id, ...achievements[id] }));
}
export function comparisonRows(first, second) {
  const rows = [ ['LeetCode Solved', 'leetcode', 'totalSolved'], ['Codeforces Max Rating', 'codeforces', 'maxRating'], ['GitHub Repos', 'github', 'public_repos'] ];
  return rows.map(([name, platform, key]) => ({ name, player1: first?.[platform]?.[key] ?? null, player2: second?.[platform]?.[key] ?? null }));
}
