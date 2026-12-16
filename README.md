# edin-back

API REST de **EDIN**, el sistema de historias clínicas del centro terapéutico.
NestJS 12 + TypeScript estricto + Prisma 7 + PostgreSQL.

Las decisiones técnicas están en Notion (Edin → Arquitectura, ADR-001 a ADR-005).

## Requisitos

- Node.js 22 o más nuevo
- Docker (Docker Desktop u OrbStack) para la base local

## Cómo levantarlo

```bash
# 1. Dependencias (también genera el cliente de Prisma en src/generated/)
npm install

# 2. Variables de entorno
cp .env.example .env

# 3. Base de datos local (Postgres 17 en el puerto 5432) y Mailpit
npm run db:up

# 4. Migraciones (cuando haya modelos en prisma/schema.prisma)
npm run db:migrate

# 5. Back en modo desarrollo, con recarga al guardar
npm run start:dev
```

Comprobá que todo anda:

```bash
curl http://localhost:3000/health
# {"status":"ok","info":{"database":{"status":"up",...}},...}
```

Si la base está apagada, `/health` responde **503** con `"database": { "status": "down" }`.

## Scripts

| Script | Qué hace |
| --- | --- |
| `npm run start:dev` | Levanta el back con recarga automática |
| `npm run build` / `npm run start:prod` | Compila a `dist/` y lo ejecuta |
| `npm run db:up` / `npm run db:down` | Prende / apaga el Postgres local (los datos quedan en un volumen) |
| `npm run db:migrate` | Crea y aplica migraciones a partir de `prisma/schema.prisma` |
| `npm run db:studio` | Abre Prisma Studio para mirar la base |
| `npm test` | Tests unitarios (Vitest) |
| `npm run test:e2e` | Tests end to end (necesitan Postgres levantado; usan su propia base `edin_test`) |
| `npm run lint` / `npm run typecheck` / `npm run format` | Calidad de código |

## Estructura

```
src/
├── main.ts              # Arranca la app y escucha en PORT
├── app.setup.ts         # CORS y otra config HTTP (la usan main.ts y los e2e)
├── app.module.ts        # Módulo raíz: importa los demás
├── config/env.ts        # Valida las variables de entorno con Zod
├── prisma/              # PrismaModule (global) y PrismaService
├── health/              # GET /health
└── generated/prisma/    # Cliente de Prisma generado (no se commitea)
prisma/schema.prisma     # Modelo de datos
prisma.config.ts         # Configuración del CLI de Prisma
docker-compose.yml       # Postgres para desarrollo
```

## Variables de entorno

Ver `.env.example`. `CORS_ORIGINS` lista los orígenes del front que pueden llamar a la API desde el navegador (en local, `http://localhost:3001`, donde corre edin-front).

Si falta una variable obligatoria o tiene un formato inválido, la app no arranca y dice cuál.

## Ingreso con Google (HU-01)

Es opcional en local: sin `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` el back arranca igual y "Continuar con Google" vuelve a `/login?error=GOOGLE_UNAVAILABLE`.

Para probarlo de verdad:

1. En Google Cloud Console → APIs y servicios → Credenciales, crear un **ID de cliente de OAuth** de tipo "Aplicación web".
2. En "URIs de redireccionamiento autorizados", agregar `http://localhost:3000/auth/google/callback` (y la del entorno de prueba cuando exista).
3. Copiar el ID y el secreto en tu `.env` (el secreto nunca va al repo).

Flujo: el botón del front es un link a `GET /auth/google`; Google vuelve a `GET /auth/google/callback`, que abre la sesión y redirige a `FRONTEND_URL` + el inicio del rol, o a `FRONTEND_URL/login?error=CODIGO` si falló (`GOOGLE_ACCOUNT_NOT_FOUND`, `USER_DISABLED`, `INVITATION_PENDING`, `GOOGLE_CANCELLED`, `GOOGLE_FAILED`, `GOOGLE_UNAVAILABLE`).

## Correos (HU-02)

En local los correos van a **Mailpit**, que levanta `npm run db:up` junto con la base: abrí http://localhost:8025 para ver lo que manda el back (por ejemplo, la invitación con el botón "Aceptar invitación"). No sale nada de tu máquina.

- `SMTP_URL=smtp://localhost:1025` en `.env` lo activa. Si la dejás vacía, los correos no se mandan: quedan en memoria y se registra una línea en el log (así corre el CI).
- El proveedor real para prueba y producción todavía no está elegido: va a ser otro SMTP en la misma variable, sin cambiar código.

## Entorno de prueba (deploy)

El back se publica como imagen Docker (`Dockerfile`), así que corre en cualquier hosting que acepte Docker (ADR-003). Hoy el entorno de prueba usa planes gratis:

- **Back:** Render, servicio web Docker desde la rama `develop` (se redeploya solo con cada push). En el plan gratis se duerme tras 15 minutos sin uso y tarda cerca de un minuto en despertar.
- **Base:** Neon (Postgres). Usar la conexión directa (sin `-pooler`) con `sslmode=require`.

Al arrancar, el contenedor aplica las migraciones pendientes (`prisma migrate deploy`) y después levanta la app. Si una migración falla, la versión nueva no arranca y sigue la anterior.

Variables a cargar en el hosting (nunca en el repo):

| Variable | Valor en prueba |
| --- | --- |
| `NODE_ENV` | `production` (cookies `secure`, límites de pedidos activos) |
| `DATABASE_URL` | la de Neon |
| `CORS_ORIGINS` / `FRONTEND_URL` | la URL del front en Vercel. El front reenvía `/api` al back (rewrites de Next) para que la cookie de sesión `lax` sea del mismo sitio: sin ese reenvío el login parece andar pero la sesión no persiste |
| `TRUST_PROXY` | obligatoria con `NODE_ENV=production` (sin ella no arranca): cantidad de proxies delante del back. Arrancar con `1`. Un valor más alto que los proxies reales deja que el cliente falsee su IP con `X-Forwarded-For`. Para subirla (Vercel reenviando a Render puede necesitar `2`), mandar un pedido con un `X-Forwarded-For` inventado y confirmar que esa IP no aparece en el registro de actividad |
| `GOOGLE_*` | opcionales; sin ellas el ingreso con Google queda apagado |
| `SMTP_URL` | opcional; sin ella los correos fallan con 503 (el plan gratis de Render bloquea los puertos 465 y 587) |

Los datos del entorno de prueba son inventados: nunca cargar pacientes reales.

Reglas del entorno de prueba (acordadas con Maxi el 16/12, que aprobó usar Render y Neon solo para esto):

- **Solo datos inventados.** `npm run db:seed` crea usuarios de prueba: correrlo siempre con un `SEED_PASSWORD` propio y aleatorio, nunca con el de local. Nunca cargar datos reales de pacientes ni del equipo.
- **Las migraciones se aplican solas** al deployar `develop`. Antes de mergear una migración con `DROP`, `DELETE` o cambios de tipo, revisarla a mano (ADR-005: nada se borra físicamente).
- **Logs:** Render guarda la salida de la app. Ningún log ni mensaje de error debe llevar datos de personas.
- **`TRUST_PROXY`:** si está mal, la IP que queda en el registro de actividad es la del proxy (ADR-004). Verificarla después de cada cambio de hosting.
- Antes de producción: migraciones en un paso aparte con un usuario de base propio, y la app con un usuario sin permisos para cambiar tablas.
