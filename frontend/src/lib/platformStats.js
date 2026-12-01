import axios from 'axios';

const API_BASE = import.meta.env.VITE_API_BASE_URL;
export const platformLabels = { leetcode: 'LeetCode', codeforces: 'Codeforces', github: 'GitHub' };

export async function fetchPlatformStats(platform, username, { signal, year }) {
  const label = platformLabels[platform];
  try {
    const { data } = await axios.post(`${API_BASE}/${platform}`, { username, ...(year ? { year } : {}) }, { signal });
    if (!data?.profile) throw new Error('Missing platform profile');
    return {
      data: platform === 'github' ? data : data.profile,
      errors: Array.isArray(data.warnings) ? data.warnings.map(warning => `${label}: ${warning}`) : [],
    };
  } catch (error) {
    return { data: null, errors: [`${label}: ${error.response?.data?.error || 'Metrics unavailable. Please try again.'}`] };
  }
}
