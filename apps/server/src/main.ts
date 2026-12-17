import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { serverHost, serverPort } from './config.js';
import { DatabaseService } from './database/database.service.js';

const port = serverPort();
const host = serverHost();
const app = await NestFactory.create(AppModule);
app.enableShutdownHooks();

try {
  await app.get(DatabaseService).ping();
  await app.listen(port, host);
  Logger.log(`Veil is listening on ${await app.getUrl()}`, 'Server');
} catch (error) {
  await app.close();
  throw error;
}
