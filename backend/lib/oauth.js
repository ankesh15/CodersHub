const User = require('../models/User');
const { platformHandle } = require('./validation');
async function resolveGithubUser(profile, verifiedEmail) {
  // A public GitHub handle entered into another account is never proof of identity.
  const githubId = String(profile.id);
  if (!/^\d{1,20}$/.test(githubId)) throw new Error('Invalid GitHub account ID.');
  const existing = await User.findOne({ githubId });
  if (existing) return existing;
  const email = (verifiedEmail || `${githubId}@users.noreply.github.com`).toLowerCase();
  const github = platformHandle('github', profile.username);
  for (const profileHandle of [github, `${github}-${githubId}`]) {
    try {
      return await User.create({ name: profile.displayName || github, email, profile: profileHandle, github, githubId });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const sameAccount = await User.findOne({ githubId });
      if (sameAccount) return sameAccount;
      if (!error.keyPattern?.profile || await User.exists({ email })) break;
    }
  }
  throw Object.assign(new Error('A conflicting account already exists. Sign in with your password.'), { status: 409 });
}
module.exports = { resolveGithubUser };
