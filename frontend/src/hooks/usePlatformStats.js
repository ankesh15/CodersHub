import { useEffect, useState } from 'react';
import { fetchPlatformStats } from '../lib/platformStats';

const empty = { data: null, errors: [], loading: false };

function usePlatformStat(platform, username, year, refreshCount) {
  const [result, setResult] = useState(null);
  const key = `${username}:${year ?? ''}:${refreshCount}`;
  useEffect(() => {
    if (!username) return;
    const controller = new AbortController();
    fetchPlatformStats(platform, username, { signal: controller.signal, year }).then(response => {
      if (!controller.signal.aborted) setResult({ ...response, key, loading: false });
    });
    return () => controller.abort();
  }, [platform, username, year, key]);

  if (!username) return empty;
  return result?.key === key ? result : { ...empty, loading: true };
}

export default function usePlatformStats(user, year) {
  const [refreshCount, setRefreshCount] = useState(0);
  const leetcode = usePlatformStat('leetcode', user?.leetcode || '', year, refreshCount);
  const codeforces = usePlatformStat('codeforces', user?.codeforces || '', undefined, refreshCount);
  const github = usePlatformStat('github', user?.github || '', undefined, refreshCount);
  const pending = { leetcode: leetcode.loading, codeforces: codeforces.loading, github: github.loading };
  return {
    leetcode: leetcode.data,
    codeforces: codeforces.data,
    github: github.data,
    errors: [...leetcode.errors, ...codeforces.errors, ...github.errors],
    pending,
    loading: Object.values(pending).some(Boolean),
    refresh: () => setRefreshCount(count => count + 1),
  };
}
