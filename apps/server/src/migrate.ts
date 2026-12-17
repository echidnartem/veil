import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

import { databaseConfig } from './config.js';

await runner({
  databaseUrl: databaseConfig(),
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
  direction: 'up',
  migrationsTable: 'veil_migrations',
  checkOrder: true,
});
