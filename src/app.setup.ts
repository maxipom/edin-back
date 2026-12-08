import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './config/env.js';

/**
 * Configuración de la app HTTP que no depende de los módulos:
 * la usan main.ts y los tests e2e, así los tests prueban lo mismo
 * que corre de verdad.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  // CORS: el navegador bloquea las respuestas de otro origen salvo que el
  // back las autorice. Solo se autorizan los orígenes de CORS_ORIGINS.
  // credentials: true deja que el navegador mande cookies; lo va a
  // necesitar la sesión con cookie httpOnly (ADR-004).
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true,
  });
}
