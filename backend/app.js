const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const mongoose = require('mongoose');
const session = require('express-session');
const { Passport } = require('passport');
const GitHubStrategy = require('passport-github2').Strategy;
const { rateLimit } = require('express-rate-limit');
const { randomBytes } = require('crypto');
const axios = require('axios');
const { resolveGithubUser } = require('./lib/oauth');
const { runtimeConfig, SESSION_MAX_AGE_MS } = require('./lib/config');
const { createPlatformRouter } = require('./routes/platforms');

function createApp({ store, databaseReady = () => mongoose.connection.readyState === 1, platformOptions } = {}) {
  const app = express();
  const { production, frontendUrl, backendUrl, oauthEnabled, trustProxyHops, cookieSameSite } = runtimeConfig();
  if (production && !store) throw new Error('Production requires a persistent session store.');
  app.set('trust proxy', trustProxyHops || false);
  app.disable('x-powered-by');
  app.use(helmet());
  // CORS alone does not reject state-changing cross-origin requests.
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if ((origin && origin !== frontendUrl) || (!origin && req.method === 'POST' && req.get('sec-fetch-site') === 'cross-site')) {
      return res.status(403).json({ error: 'Origin is not allowed.' });
    }
    next();
  });
  app.use(cors({ origin: frontendUrl, credentials: true }));
  app.use(express.json({ limit: '16kb' }));
  app.use((req, res, next) => {
    const approvedEmptyLogout = req.path === '/api/auth/logout' && req.get('origin') === frontendUrl && !req.get('content-type');
    if (req.method === 'POST' && !req.is('application/json') && !approvedEmptyLogout) {
      return res.status(415).json({ error: 'Content-Type must be application/json.' });
    }
    if (approvedEmptyLogout) req.body = {};
    if (req.method === 'POST' && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) {
      return res.status(400).json({ error: 'Request body must be a JSON object.' });
    }
    next();
  });
  const cookie = { httpOnly: true, secure: production, sameSite: cookieSameSite, maxAge: SESSION_MAX_AGE_MS };
  app.locals.cookieOptions = { httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite, path: '/' };
  app.locals.frontendUrl = frontendUrl;
  app.locals.databaseReady = databaseReady;
  const authRoutes = ['/api/auth', '/api/user/bookmark', '/api/user/update'];
  const loadSession = session({ secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'), store, resave: false, saveUninitialized: false, cookie });
  app.use(authRoutes, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const authLimit = { windowMs: 15 * 60 * 1000, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many authentication requests. Please try again later.' } };
  app.use('/api/auth', rateLimit({ ...authLimit, limit: 100 }));
  app.post('/api/auth/login', rateLimit({ ...authLimit, limit: 15, skipSuccessfulRequests: true }));
  app.post('/api/auth/register', rateLimit({ ...authLimit, limit: 10 }));
  app.use(authRoutes, (req, res, next) => {
    if (store && !databaseReady() && req.get('cookie')) {
      return res.status(503).json({ error: 'Session storage is unavailable. Please try again later.' });
    }
    loadSession(req, res, error => {
      if (error) return next(Object.assign(new Error('Session storage is unavailable.'), { status: 503 }));
      if (req.session.userId || req.session.passport?.user) {
        const expires = req.session.authenticatedAt === undefined
          ? Date.parse(req.session.cookie.expires)
          : req.session.authenticatedAt + SESSION_MAX_AGE_MS;
        if (Number.isFinite(expires) && expires <= Date.now()) {
          return req.session.regenerate(regenerationError => {
            if (regenerationError) return next(Object.assign(new Error('Session storage is unavailable.'), { status: 503 }));
            res.clearCookie('connect.sid', app.locals.cookieOptions);
            next();
          });
        }
      }
      next();
    });
  });
  const passport = new Passport();
  app.use('/api/auth/github', passport.initialize());
  app.locals.oauthEnabled = oauthEnabled;
  if (oauthEnabled) {
    passport.use(new GitHubStrategy({
      clientID: process.env.GITHUB_CLIENT_ID,
      clientSecret: process.env.GITHUB_CLIENT_SECRET,
      callbackURL: `${backendUrl}/api/auth/github/callback`,
      state: true,
    }, async (accessToken, refreshToken, profile, done) => {
      try {
        const emailResponse = await axios.get('https://api.github.com/user/emails', {
          headers: { Authorization: `Bearer ${accessToken}` }, timeout: 8000, maxRedirects: 0, maxContentLength: 256 * 1024,
        });
        const email = emailResponse.data.find(item => item.primary && item.verified)?.email;
        done(null, await resolveGithubUser(profile, email));
      } catch (error) { done(error); }
    }));
  }
  app.get('/', (req, res) => res.send('Coders Profile Hub Backend is running!'));
  app.get('/api/live', (req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok' }));
  app.get('/api/health', (req, res) => {
    const ready = databaseReady();
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'degraded', database: ready ? 'connected' : 'unavailable' });
  });
  app.use(['/api/user', '/api/users'], rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many profile requests. Please try again shortly.' } }));
  app.use('/api', require('./routes/user')(passport));
  app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'Too many platform requests. Please try again shortly.' } }), createPlatformRouter(platformOptions));
  app.use((req, res) => res.status(404).json({ error: 'Route not found.' }));
  app.use((error, req, res, next) => {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (error.code === 11000) return res.status(409).json({ error: 'Email or profile handle already registered.' });
    const databaseError = /^Mongo(?:Network|ServerSelection|NotConnected|TopologyClosed)/.test(error.name || '') || error.name === 'MongooseServerSelectionError';
    const status = databaseError ? 503 : error.status || (error.name === 'ValidationError' || error.name === 'CastError' ? 400 : 500);
    if (status >= 500) console.error(JSON.stringify({ event: 'request_failed', status, method: req.method }));
    const message = error.type === 'entity.parse.failed' ? 'Invalid JSON request body.'
      : status === 503 ? 'Service unavailable. Please try again later.'
      : status < 500 ? error.message : 'Request failed. Please try again later.';
    res.status(status).json({ error: message });
  });
  return app;
}
module.exports = { createApp };
