import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module.js';
import { serverHost, serverPort } from './config.js';
import { DatabaseService } from './database/database.service.js';

const port = serverPort();
const host = serverHost();
const app = await NestFactory.create<NestExpressApplication>(AppModule);
app.useStaticAssets(fileURLToPath(new URL('../../client/dist/web/', import.meta.url)));
app.enableShutdownHooks();

try {
  await app.get(DatabaseService).ping();
  await app.listen(port, host);
  Logger.log(`Veil is listening on ${await app.getUrl()}`, 'Server');
} catch (error) {
  await app.close();
  throw error;
}
