import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import axios from 'axios';
import { ToastContainer } from 'react-toastify';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './Layout';
import Landing from './Landing';
import 'react-toastify/dist/ReactToastify.css';
import './index.css';

const Dashboard = lazy(() => import('./App'));
const Users = lazy(() => import('./Users'));
const Result = lazy(() => import('./Result'));
const Form = lazy(() => import('./Form'));
const About = lazy(() => import('./About'));
const Login = lazy(() => import('./Login'));
const Search = lazy(() => import('./Search'));
const Compare = lazy(() => import('./Compare'));

axios.defaults.withCredentials = true;
axios.defaults.timeout = 35000;

const API_BASE = import.meta.env.VITE_API_BASE_URL;

function Loading({ children }) {
  return <p role="status" className="py-16 text-center text-sm text-gray-500 dark:text-gray-400">{children}</p>;
}

function Root() {
  const location = useLocation();
  const [user, setUser] = useState(null);
  const [restoring, setRestoring] = useState(true);
  const [sessionError, setSessionError] = useState(false);
  const pendingSession = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    pendingSession.current = controller;
    axios.get(`${API_BASE}/auth/me`, { signal: controller.signal, timeout: 10000 })
      .then(({ data }) => { if (!controller.signal.aborted) setUser(data?.user ?? null); })
      .catch(error => { if (!controller.signal.aborted && error.response?.status !== 401) setSessionError(true); })
      .finally(() => { if (!controller.signal.aborted) setRestoring(false); });
    return () => controller.abort();
  }, []);

  const updateUser = update => {
    pendingSession.current?.abort();
    setRestoring(false);
    setSessionError(false);
    setUser(update);
  };

  return (
    <Layout user={user} onLogout={() => updateUser(null)} setUser={updateUser}>
      <ToastContainer position="top-right" autoClose={4000} />
      {sessionError && !user && <p role="alert" className="mb-4 rounded-lg border border-yellow-500/30 p-3 text-sm">Could not restore your session. Check the backend connection, then reload or sign in.</p>}
      <ErrorBoundary key={location.pathname}>
        <Suspense fallback={<Loading>Loading page…</Loading>}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/dashboard" element={restoring ? <Loading>Restoring your session…</Loading> : <Dashboard user={user} setUser={updateUser} />} />
            <Route path="/leaderboard" element={<Users />} />
            <Route path="/profile" element={<About />} />
            <Route path="/register" element={<Form setUser={updateUser} />} />
            <Route path="/search" element={<Search />} />
            <Route path="/result/:profile" element={<Result user={user} setUser={updateUser} />} />
            <Route path="/login" element={<Login setUser={updateUser} />} />
            <Route path="/compare" element={<Compare />} />
            <Route path="*" element={<div className="py-16 text-center"><h1 className="text-2xl font-bold">Page not found</h1><Link to="/" className="text-yellow-600 dark:text-yellow-400">Return home</Link></div>} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <ErrorBoundary><BrowserRouter><Root /></BrowserRouter></ErrorBoundary>,
);
