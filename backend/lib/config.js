class ConfigurationError extends Error {}
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function origin(value, name, { required = false, production = false, fallback } = {}) {
  if (!value && required) throw new ConfigurationError(`Production requires ${name}.`);
  let url;
  try { url = new URL(value || fallback); } catch { throw new ConfigurationError(`${name} must be an HTTP(S) origin.`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/' || (production && url.protocol !== 'https:')) {
    throw new ConfigurationError(`${name} must be ${production ? 'an HTTPS' : 'an HTTP(S)'} origin without a path, credentials, query or fragment.`);
  }
  return url.origin;
}
function runtimeConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  if (production && (!env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 32 || env.SESSION_SECRET === 'replace_with_a_random_secret_at_least_32_characters')) {
    throw new ConfigurationError('Production requires SESSION_SECRET with at least 32 characters.');
  }
  const frontendUrl = origin(env.FRONTEND_URL, 'FRONTEND_URL', { required: production, production, fallback: 'http://localhost:5173' });
  const oauthEnabled = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
  if (Boolean(env.GITHUB_CLIENT_ID) !== Boolean(env.GITHUB_CLIENT_SECRET)) {
    throw new ConfigurationError('Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to enable OAuth, or leave both unset.');
  }
  const backendUrl = env.BACKEND_URL || oauthEnabled || !production
    ? origin(env.BACKEND_URL, 'BACKEND_URL', { required: production && oauthEnabled, production, fallback: 'http://localhost:5000' })
    : null;
  const trustProxyHops = env.TRUST_PROXY_HOPS ?? (production ? '1' : '0');
  if (!/^[0-9]$/.test(trustProxyHops)) throw new ConfigurationError('TRUST_PROXY_HOPS must be between 0 and 9.');
  const cookieSameSite = env.SESSION_COOKIE_SAME_SITE || (production ? 'none' : 'lax');
  if (cookieSameSite !== 'lax' && !(production && cookieSameSite === 'none')) {
    throw new ConfigurationError('SESSION_COOKIE_SAME_SITE must be lax, or none with production HTTPS.');
  }
  const port = env.PORT ?? '5000';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new ConfigurationError('PORT must be between 0 and 65535.');
  return { production, frontendUrl, backendUrl, oauthEnabled, trustProxyHops: Number(trustProxyHops), cookieSameSite, port: Number(port) };
}
module.exports = { ConfigurationError, runtimeConfig, SESSION_MAX_AGE_MS };
