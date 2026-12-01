import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { fetchPlatformStats, platformLabels } from "./lib/platformStats";
import { comparisonRows } from "./lib/metrics";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { Code, GitBranch, Cpu, Loader2 } from "lucide-react";
import { toast } from "react-toastify";

const Compare = () => {
  const [user1, setUser1] = useState("");
  const [user2, setUser2] = useState("");
  const [data1, setData1] = useState(null);
  const [data2, setData2] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState([]);
  const activeRequest = useRef(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  const API_BASE = import.meta.env.VITE_API_BASE_URL;

  const handleCompare = async (e) => {
    e.preventDefault();
    if (activeRequest.current) return;
    const handles = [user1, user2].map(value => value.trim().toLowerCase());
    if (handles.some(handle => !handle)) {
      toast.warning("Please enter both handles.");
      return;
    }
    const controller = new AbortController();
    activeRequest.current = controller;
    const { signal } = controller;
    setLoading(true);
    setErrors([]);
    setData1(null);
    setData2(null);

    try {
      const profiles = new Map([...new Set(handles)].map(profile => [
        profile, axios.post(`${API_BASE}/user`, { profile }, { signal }).then(({ data }) => data),
      ]));
      const [first, second] = await Promise.all(handles.map(handle => profiles.get(handle)));
      const requests = new Map();
      async function load(profile) {
        const result = { profile, errors: [] };
        const entries = await Promise.all(Object.keys(platformLabels).map(async platform => {
          const username = profile[platform]?.trim().toLowerCase();
          if (!username) return [platform, null, []];
          const key = `${platform}:${username}`;
          if (!requests.has(key)) requests.set(key, fetchPlatformStats(platform, username, { signal }));
          const { data, errors: issues } = await requests.get(key);
          return [platform, platform === 'github' ? data?.profile ?? null : data, issues];
        }));
        for (const [platform, data, issues] of entries) {
          result[platform] = data;
          result.errors.push(...issues.map(issue => `@${profile.profile} ${issue}`));
        }
        return result;
      }
      const [left, right] = await Promise.all([load(first), load(second)]);
      if (signal.aborted) return;
      setData1(left);
      setData2(right);
      setErrors([...new Set([...left.errors, ...right.errors])]);
    } catch (error) {
      if (!signal.aborted) toast.error(error.response?.data?.error || "Could not load profiles. Check your connection and try again.");
    } finally {
      activeRequest.current = null;
      if (!signal.aborted) setLoading(false);
      controller.abort();
    }
  };

  const getChartData = () => {
    if (!data1 || !data2) return [];
    return comparisonRows(data1, data2);
  };

  const compareVal = (val1, val2) => {
    if (val1 == null || val2 == null) return "text-gray-500";
    if (val1 === val2) return "text-gray-500";
    return val1 > val2 ? "text-green-500 font-bold" : "text-gray-400";
  };

  return (
    <div className="space-y-10 py-6 animate-in fade-in duration-500">
      <div className="text-center space-y-2">
        <h1 className="text-4xl font-extrabold tracking-tight text-gray-900 dark:text-white">
          Compare <span className="text-yellow-500">Developers</span>
        </h1>
        <p className="text-gray-500 dark:text-gray-400 max-w-xl mx-auto">
          Compare solve counts, ratings, repository counts, and consistency across platforms side-by-side.
        </p>
      </div>

      {/* Input Form */}
      <div className="max-w-2xl mx-auto bg-white dark:bg-[#0f1115] border border-gray-200 dark:border-gray-800 p-6 rounded-2xl shadow-xs">
        <form onSubmit={handleCompare} className="flex flex-col sm:flex-row gap-4 items-center">
          <div className="flex-1 w-full relative">
            <input
              type="text"
              className="w-full bg-gray-50 dark:bg-[#1a1c23] border border-gray-200 dark:border-gray-800 rounded-xl px-4 py-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-yellow-500 text-gray-900 dark:text-white"
              aria-label="First developer handle"
              placeholder="Developer Handle 1 (e.g. john)"
              value={user1}
              onChange={(e) => setUser1(e.target.value)}
              required
            />
          </div>
          <span className="text-gray-400 font-bold text-xs uppercase">VS</span>
          <div className="flex-1 w-full relative">
            <input
              type="text"
              className="w-full bg-gray-50 dark:bg-[#1a1c23] border border-gray-200 dark:border-gray-800 rounded-xl px-4 py-3 text-sm focus:outline-hidden focus:ring-2 focus:ring-yellow-500 text-gray-900 dark:text-white"
              aria-label="Second developer handle"
              placeholder="Developer Handle 2 (e.g. jane)"
              value={user2}
              onChange={(e) => setUser2(e.target.value)}
              required
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full sm:w-auto bg-yellow-500 hover:bg-yellow-600 text-white font-bold rounded-xl px-6 py-3 transition-all active:scale-95 disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                Comparing
              </>
            ) : (
              "Compare"
            )}
          </button>
        </form>
      </div>

      {loading && (
        <div className="flex flex-col items-center justify-center py-20 space-y-4">
          <Loader2 className="w-10 h-10 text-yellow-500 animate-spin" />
          <p className="text-gray-500 dark:text-gray-400 text-sm">Fetching metrics and syncing profiles...</p>
        </div>
      )}

      {errors.length > 0 && <div role="alert" className="rounded-xl border border-yellow-500/30 p-4 text-sm text-yellow-700 dark:text-yellow-400">{errors.map((error, index) => <p key={index}>{error}</p>)}</div>}
      {/* Comparison Grid & Dashboard */}
      {data1 && data2 && !loading && (
        <div className="space-y-8 animate-in fade-in duration-500">
          
          {/* Header comparison */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-center max-w-4xl mx-auto">
            <div className="bg-white dark:bg-[#0f1115] border border-gray-200 dark:border-gray-800 p-6 rounded-2xl">
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white capitalize">{data1.profile.name}</h3>
              <p className="text-sm text-yellow-500 font-medium mt-1">@{data1.profile.profile}</p>
            </div>
            <div className="bg-white dark:bg-[#0f1115] border border-gray-200 dark:border-gray-800 p-6 rounded-2xl">
              <h3 className="text-2xl font-bold text-gray-900 dark:text-white capitalize">{data2.profile.name}</h3>
              <p className="text-sm text-yellow-500 font-medium mt-1">@{data2.profile.profile}</p>
            </div>
          </div>

          {/* Side by side stats comparison */}
          <div className="bg-white dark:bg-[#0f1115] border border-gray-200 dark:border-gray-800 rounded-2xl overflow-hidden max-w-4xl mx-auto">
            <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-800">
              <h3 className="font-bold text-gray-950 dark:text-white text-lg">Platform Performance Matrix</h3>
            </div>
            
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {/* LeetCode comparison row */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-xl ${compareVal(data1.leetcode?.totalSolved ?? null, data2.leetcode?.totalSolved ?? null)}`}>
                  {data1.leetcode?.totalSolved ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center gap-1">
                  <div className="p-2 bg-yellow-500/10 rounded-lg text-yellow-500"><Code size={18} /></div>
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">LeetCode Solved</span>
                </div>
                <div className={`text-xl ${compareVal(data2.leetcode?.totalSolved ?? null, data1.leetcode?.totalSolved ?? null)}`}>
                  {data2.leetcode?.totalSolved ?? "N/A"}
                </div>
              </div>

              {/* Codeforces comparison row */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-xl ${compareVal(data1.codeforces?.maxRating ?? null, data2.codeforces?.maxRating ?? null)}`}>
                  {data1.codeforces?.maxRating ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center gap-1">
                  <div className="p-2 bg-red-500/10 rounded-lg text-red-500"><Cpu size={18} /></div>
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Codeforces Max</span>
                </div>
                <div className={`text-xl ${compareVal(data2.codeforces?.maxRating ?? null, data1.codeforces?.maxRating ?? null)}`}>
                  {data2.codeforces?.maxRating ?? "N/A"}
                </div>
              </div>

              {/* GitHub Repos comparison row */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-xl ${compareVal(data1.github?.public_repos ?? null, data2.github?.public_repos ?? null)}`}>
                  {data1.github?.public_repos ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center gap-1">
                  <div className="p-2 bg-blue-500/10 rounded-lg text-blue-500"><GitBranch size={18} /></div>
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">GitHub Repos</span>
                </div>
                <div className={`text-xl ${compareVal(data2.github?.public_repos ?? null, data1.github?.public_repos ?? null)}`}>
                  {data2.github?.public_repos ?? "N/A"}
                </div>
              </div>

              {/* Leetcode Easy solves */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-base ${compareVal(data1.leetcode?.easySolved ?? null, data2.leetcode?.easySolved ?? null)}`}>
                  {data1.leetcode?.easySolved ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">LC Easy Solves</span>
                </div>
                <div className={`text-base ${compareVal(data2.leetcode?.easySolved ?? null, data1.leetcode?.easySolved ?? null)}`}>
                  {data2.leetcode?.easySolved ?? "N/A"}
                </div>
              </div>

              {/* Leetcode Medium solves */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-base ${compareVal(data1.leetcode?.mediumSolved ?? null, data2.leetcode?.mediumSolved ?? null)}`}>
                  {data1.leetcode?.mediumSolved ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">LC Medium Solves</span>
                </div>
                <div className={`text-base ${compareVal(data2.leetcode?.mediumSolved ?? null, data1.leetcode?.mediumSolved ?? null)}`}>
                  {data2.leetcode?.mediumSolved ?? "N/A"}
                </div>
              </div>

              {/* Leetcode Hard solves */}
              <div className="grid grid-cols-3 p-6 text-center items-center">
                <div className={`text-base ${compareVal(data1.leetcode?.hardSolved ?? null, data2.leetcode?.hardSolved ?? null)}`}>
                  {data1.leetcode?.hardSolved ?? "N/A"}
                </div>
                <div className="flex flex-col items-center justify-center">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">LC Hard Solves</span>
                </div>
                <div className={`text-base ${compareVal(data2.leetcode?.hardSolved ?? null, data1.leetcode?.hardSolved ?? null)}`}>
                  {data2.leetcode?.hardSolved ?? "N/A"}
                </div>
              </div>
            </div>
          </div>

          {/* Comparative Chart */}
          <div className="bg-white dark:bg-[#0f1115] border border-gray-200 dark:border-gray-800 p-6 rounded-2xl max-w-4xl mx-auto">
            <h3 className="font-bold text-gray-950 dark:text-white text-lg mb-6">Visual Comparison Chart</h3>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={getChartData()} margin={{ top: 20, right: 30, left: 20, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#222" />
                  <XAxis dataKey="name" stroke="#888" />
                  <YAxis stroke="#888" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111",
                      border: "none",
                      borderRadius: "8px",
                      color: "#fff",
                    }}
                  />
                  <Legend />
                  <Bar name={`@${data1.profile.profile}`} dataKey="player1" fill="#eab308" radius={[4, 4, 0, 0]} />
                  <Bar name={`@${data2.profile.profile}`} dataKey="player2" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

        </div>
      )}
    </div>
  );
};

export default Compare;
