# CLAUDE.md · edin-back

Back de EDIN (historias clínicas de un centro terapéutico). Un solo desarrollador: Maxi.
Responder en español rioplatense y explicar las decisiones de Nest de forma didáctica.

## Fuente de verdad

- Notion, página "Edin": hitos, alcance, modelo de dominio y casos de uso.
- Notion → Arquitectura: ADR-001 a ADR-005. Respetarlos. Si algo los contradice, proponerlo antes de cambiarlo.
- Resumen de lo que más impacta acá:
  - ADR-001: NestJS + TypeScript, API REST, módulos alineados con los hitos (Equipo, Historias clínicas, Documentación, Tablero), permisos con guards por endpoint.
  - ADR-002: PostgreSQL + Prisma. Archivos fuera de la base (almacenamiento tipo S3; en la base solo metadatos y hash). Fichas de admisión como Pregunta/Respuesta en filas, sin columnas JSON.
  - ADR-003: código sin dependencias de un proveedor (Docker + Postgres estándar + S3 compatible).
  - ADR-004: auth en el back con Passport (Google + local), hash argon2/bcrypt, token en cookie httpOnly, registro de actividad de ingresos, firmas y accesos a HC.
  - ADR-005: nada se borra físicamente (baja lógica); evoluciones firmadas no se editan.

## Reglas de trabajo

- No hacer commit ni push sin mostrarle antes a Maxi qué se va a commitear y esperar su ok.
- No agregar servicios externos que reciban datos (telemetría, logs en la nube, etc.) sin acordarlo: son datos de salud.

## Stack y convenciones

- Todo el código en inglés: identificadores, nombres de archivo, tablas, comentarios y mensajes de commit. Los textos que ve el usuario y los datos (ej. nombres de roles) quedan en español.
- NestJS 12, ESM: los imports relativos terminan en `.js`; no existe `__dirname` (usar `import.meta.dirname`).
- TypeScript estricto (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, etc.). No relajar flags para que compile.
- Prisma 7 con el generador `prisma-client`: el cliente se genera en `src/generated/prisma` (ignorado por git) y se importa desde `../generated/prisma/client.js`. La conexión usa el driver adapter `@prisma/adapter-pg`. La URL del CLI está en `prisma.config.ts`.
- Un solo `PrismaService` (en `PrismaModule`, global). Nunca `new PrismaClient()` en otro lado.
- Configuración con `@nestjs/config`; toda variable nueva se agrega al esquema Zod de `src/config/env.ts` y a `.env.example`. Leerlas con `ConfigService<Env, true>`, no con `process.env`.
- Un módulo de Nest por área funcional (`src/<modulo>/`), con controller, service y DTOs.
- Tests con Vitest (`vi.fn()`, no `jest.fn()`): unitarios al lado del código (`*.spec.ts`), e2e en `test/` (`*.e2e-spec.ts`, necesitan Postgres levantado). Los e2e usan su propia base (`<base>_test`, la crea y migra `test/global-setup.ts`): nunca correrlos contra la de desarrollo.
- Lint con oxlint, formato con Prettier (comillas simples, trailing commas).

## Comandos

- `npm run db:up` → Postgres local (docker-compose).
- `npm run start:dev` → back en http://localhost:3000; `GET /health` chequea la base.
- `npm test`, `npm run test:e2e`, `npm run lint`, `npm run typecheck`.
- `npm run db:migrate` → nueva migración tras cambiar `prisma/schema.prisma`.
- `npm run db:seed` → usuarios de prueba (`prisma/seed.ts`); también destraba los bloqueados.

## Documentación de Nest y Prisma

- Nest 12 es más nuevo que lo que conocen muchos modelos: https://docs.nestjs.com/llms.txt
- En `.claude/skills/` están las skills oficiales de Nest (las instaló `nest new`). Para Prisma 7: https://www.prisma.io/docs
