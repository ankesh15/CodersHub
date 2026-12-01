const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  profile: { type: String, required: true, unique: true },
  password: { type: String, select: false },
  leetcode: { type: String },
  codeforces: { type: String },
  github: { type: String },
  githubId: { type: String, unique: true, sparse: true },
  bookmarks: [{ type: String, default: [] }],
  achievements: [{ type: String, default: [] }],
  createdAt: { type: Date, default: Date.now }
});

userSchema.index({ createdAt: -1, _id: -1 });

module.exports = mongoose.model('User', userSchema);
