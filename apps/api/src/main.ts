import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { loadConfig } from './config/config';
import { requestContextMiddleware } from './context/request-context';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  // rawBody: the Zalo webhook signature is computed over the exact request body.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  // Behind Caddy: trust exactly one proxy hop so req.ip is the client address.
  app.set('trust proxy', config.TRUST_PROXY ? 1 : false);
  app.disable('x-powered-by');
  // National DNC lists are sent in chunks of 20 000 numbers.
  app.useBodyParser('json', { limit: '2mb' });
  app.use(helmet());
  app.use(requestContextMiddleware);
  app.setGlobalPrefix('api');
  app.enableShutdownHooks();

  await app.listen(config.PORT, '0.0.0.0');
  Logger.log(`API listening on :${config.PORT}`, 'Bootstrap');
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
