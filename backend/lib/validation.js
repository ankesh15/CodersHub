function text(value, label, { required = true, max = 100 } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) {
    throw Object.assign(new Error(`${label} must be a ${required ? 'non-empty ' : ''}string of at most ${max} characters.`), { status: 400 });
  }
  return value.trim();
}
function handle(value, label = 'Profile handle', required = true) {
  const result = text(value, label, { required, max: 64 });
  if (result && !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(result)) {
    throw Object.assign(new Error(`${label} must contain only letters, numbers, underscores, dots or hyphens.`), { status: 400 });
  }
  return result.toLowerCase();
}
function password(value, registration = false) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > 72 || (registration && [...value].length < 12)) {
    throw Object.assign(new Error(registration ? 'Use at least 12 characters and at most 72 UTF-8 bytes for your password.' : 'Enter a password of at most 72 UTF-8 bytes.'), { status: 400 });
  }
  return value;
}
const platformPatterns = {
  github: /^[a-z\d]+(?:-[a-z\d]+)*$/i,
  codeforces: /^[a-z\d_.-]+$/i,
  leetcode: /^[a-z\d_-]+$/i,
  codechef: /^[a-z\d_]+$/i,
};
function platformHandle(platform, value) {
  const username = handle(value, `${platform} username`);
  if (!platformPatterns[platform].test(username) || (platform === 'github' && username.length > 39)) {
    throw Object.assign(new Error(`Invalid ${platform} username.`), { status: 400 });
  }
  return username;
}
module.exports = { text, handle, password, platformHandle };
