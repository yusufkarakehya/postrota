import 'reflect-metadata';
import { startTracing } from '@bitig/shared/tracing';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const stopTracing = startTracing('bitig-api');
const app = await createApp(config);
await app.listen(config.PORT, '0.0.0.0');
app.getHttpServer().once('close', () => void stopTracing());
