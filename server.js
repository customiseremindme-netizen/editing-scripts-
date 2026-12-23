import { config } from './src/config.js';
import { bootstrap } from './src/bootstrap.js';
import { createApp } from './src/app.js';
import { db } from './src/db.js';

// No top-level await here: some hosts start the app with require(), which does not allow it.
async function start() {
  await bootstrap();
  if (config.production && config.dataDirIsDefault) {
    console.warn('DATA_DIR is not set. Orders and product files are stored inside the app folder and can be lost on the next deploy.');
  }
  const server = createApp().listen(config.port, () => console.log(`Store running at ${config.baseUrl} (admin: ${config.baseUrl}/admin)`));

  // Large product files can take longer than Node's default five minutes to upload.
  server.requestTimeout = 60 * 60_000;

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      server.close(() => { db.close(); process.exit(0); });
      setTimeout(() => process.exit(0), 8000).unref();
    });
  }
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
