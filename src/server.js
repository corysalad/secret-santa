import 'dotenv/config';
import path from 'node:path';
import { createDatabase } from './db.js';
import { buildApp } from './app.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.resolve('santa.db');

const db = createDatabase(DB_PATH);
const sessionSecret = process.env.SESSION_SECRET?.trim() || db.getOrCreateSessionSecret();

const app = buildApp({
  db,
  sessionSecret,
  env: process.env,
  logger: {
    level: process.env.LOG_LEVEL || 'info'
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'Shutting down server');
  try {
    await app.close();
  } finally {
    db.close();
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

try {
  await app.listen({ port: PORT, host: HOST });
} catch (err) {
  app.log.error(err);
  db.close();
  process.exit(1);
}
