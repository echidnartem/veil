import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../dist/app.module.js';

export async function withServer(run, { port = 0, staticDir } = {}) {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  try {
    if (staticDir) app.useStaticAssets(staticDir);
    await app.listen(port, '127.0.0.1');
    await run(await app.getUrl(), app);
  } finally {
    await app.close();
  }
}
