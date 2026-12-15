const { MongoMemoryServer } = require('mongodb-memory-server');
const fs = require('fs');
const path = require('path');

async function startDevMongo() {
  const configuredDir = process.env.MONGO_DATA_DIR;
  const dbDir = configuredDir
    ? path.resolve(configuredDir)
    : path.join(__dirname, '..', '.db-data');
  const port = Number(process.env.MONGO_PORT || 27017);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  try {
    const mongod = await MongoMemoryServer.create({
      instance: {
        port,
        dbPath: dbDir,
        storageEngine: 'wiredTiger',
      },
    });

    console.log(`[DevMongo] Standalone MongoDB server running on 127.0.0.1:${port} at mongodb://127.0.0.1:${port}/nextrial`);
    console.log(`[DevMongo] Data persistence path: ${dbDir}`);

    const keepAlive = setInterval(() => {}, 60000);
    process.on('SIGINT', async () => {
      clearInterval(keepAlive);
      await mongod.stop();
      process.exit(0);
    });
  } catch (err) {
    console.error('[DevMongo] Error starting local MongoDB:', err.message);
  }
}

if (require.main === module) {
  startDevMongo();
}

module.exports = { startDevMongo };
