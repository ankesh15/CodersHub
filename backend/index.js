if (!['production', 'test'].includes(process.env.NODE_ENV)) {
  require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
}
const mongoose = require('mongoose');
const MongoStore = require('connect-mongo');
const { createApp } = require('./app');
const { ConfigurationError, runtimeConfig } = require('./lib/config');
const User = require('./models/User');
mongoose.set('bufferCommands', false);
async function start() {
  const { production, port } = runtimeConfig();
  let store;
  let stopping = false;
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (production && !uri) throw new ConfigurationError('Production requires MONGO_URI (or MONGODB_URI).');
  try {
    if (uri) {
      try {
        await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 10000 });
        await User.init();
        store = MongoStore.create({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name, collectionName: 'sessions' });
        store.on('error', () => console.error(JSON.stringify({ event: 'session_store_error' })));
        // Wait for the session TTL index before serving or closing this client.
        await store.collectionP;
        console.log(JSON.stringify({ event: 'database_ready' }));
      } catch {
        store = undefined;
        await mongoose.disconnect();
        console.error(JSON.stringify({ event: 'database_startup_failed' }));
      }
    }
    if (!store && production) throw new ConfigurationError('Production startup requires MongoDB and its application indexes.');
    mongoose.connection.on('disconnected', () => console.error(JSON.stringify({ event: 'database_disconnected' })));
    mongoose.connection.on('error', () => console.error(JSON.stringify({ event: 'database_connection_error' })));
    const app = createApp({ store, databaseReady: () => !stopping && mongoose.connection.readyState === 1 });
    const server = app.listen(port);
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    console.log(JSON.stringify({ event: 'listening', port: server.address().port }));
    const stop = () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => server.closeAllConnections(), 8000);
      deadline.unref();
      server.close(async () => {
        clearTimeout(deadline);
        try { await mongoose.disconnect(); } catch { process.exitCode = 1; }
        process.removeListener('SIGTERM', stop);
        process.removeListener('SIGINT', stop);
      });
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    return server;
  } catch (error) {
    await mongoose.disconnect();
    throw error;
  }
}
if (require.main === module) start().catch(error => {
  const reason = error instanceof ConfigurationError ? error.message : ['EADDRINUSE', 'EACCES'].includes(error.code) ? error.code : 'Startup failed.';
  console.error(JSON.stringify({ event: 'startup_failed', reason }));
  process.exitCode = 1;
});
module.exports = { start };
