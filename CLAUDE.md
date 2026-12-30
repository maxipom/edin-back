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
- Una transacción se corta a los 5 s. `LONG_TRANSACTION` (20 s) es solo para asignar terapeuta y guardar la ficha del paciente: tiene tomada una fila que otros esperan.
- Configuración con `@nestjs/config`; toda variable nueva se agrega al esquema Zod de `src/config/env.ts` y a `.env.example`. Leerlas con `ConfigService<Env, true>`, no con `process.env`.
- Un módulo de Nest por área funcional (`src/<modulo>/`), con controller, service y DTOs.
- Tests con Vitest (`vi.fn()`, no `jest.fn()`): unitarios al lado del código (`*.spec.ts`), e2e en `test/` (`*.e2e-spec.ts`, necesitan Postgres levantado). Los e2e usan su propia base (`<base>_test`, la crea y migra `test/global-setup.ts`): nunca correrlos contra la de desarrollo.
- Lint con oxlint, formato con Prettier (comillas simples, trailing commas).

## Historias clínicas (`src/clinical-records/`)

- Quién ve qué: `clinical-access.ts`. `records.view_all` (Dirección) ve todo; `records.treat` solo las historias que tiene a cargo. El filtro va en la consulta, no después: lo que no se trae no se puede filtrar mal.
- `Document.areaId` vacío = documento general del paciente. Al crear uno de un área, guardarla siempre: sin área lo ven todos sus terapeutas.
- Estado de una historia: `clinical_record.closed_at`. Se escribe en la misma transacción que su fila en `clinical_record_closure` (motivo, quién, reapertura). El diagnóstico vigente es la última fila de `diagnosis`; si corrige a otro cargado mal, lo dice en `corrects_id` y el anterior se muestra con "Error".
- Reglas que cuida la base (índices parciales y triggers, solo en la migración): una historia abierta por paciente y área, un borrador por historia, nada firmado se edita, y ninguna fila de paciente, historia, evolución, sección o documento se borra (un borrador se descarta con `discarded_at`).
- Todo lo que escribe en una historia pasa por `RecordAccessService.change()`: chequea permiso, toma la fila de la historia (`FOR UPDATE`) y vuelve a chequear adentro. Así cerrar, firmar y guardar el borrador se esperan entre sí.
- Borradores (`drafts.service.ts`): cada guardado manda la `version` sobre la que se escribió; si ya cambió, 409 `DRAFT_CHANGED` y no se pisa nada. Solo su autor sabe que existe. Textos en Markdown.
- Firma (`src/signatures/`): `verify()` va antes de la transacción (un intento fallido queda contado aunque no se firme nada) y `sign()` adentro. Se pide contraseña solo si la sesión entró con Google y todavía no la escribió (`session.password_verified_at`). Cinco errores pausan la firma, no la sesión.
- No cambiar `evolutionHash` ni `noteHash` (`evolution-content.ts`): las firmas anteriores parecerían alteradas.
- Una historia cerrada no recibe nada más, tampoco notas aclaratorias (decidido por Maxi el 29/12). Las que Dirección firmó antes se siguen viendo.
- Conflictos: 409 con un código (`RECORD_CLOSED`, `DRAFT_PENDING`, `AREA_TAKEN`…); el texto lo pone el front.
- Registro de actividad: las lecturas usan `recordBestEffort` (también las que solo piden más evoluciones); la firma y la copia usan `record(evento, tx)` en la misma transacción. Nunca guardar textos clínicos en `details`.
- Listados paginados (evoluciones, admisiones, registro general): `page`, `pageSize` y el total; la página se acota con `shownPage()` (`src/common/pages.ts`).
- Abrir otra historia sin admisión (HU-57): `new-records.service.ts`, solo `records.manage`. Las opciones traen también la última cerrada del área, para ofrecer reabrirla. Áreas y terapeutas disponibles: `area-therapists.ts`, el mismo listado que al asignar.
- Leer una historia ajena (HU-30): `record-readers.ts`. Un acceso (`record_access`) vale hasta `expires_on` inclusive, si no se quitó y si quien lee todavía tiene una historia abierta de ese paciente; las tres cosas se miran en la consulta. `openableRecords()` (propias y prestadas) va solo donde se lee: todo lo demás sigue con `readableRecords()`. Quien lee no ve el motivo de cierre.
- Datos de prueba: `prisma/clinical-fixtures.ts` (seed y e2e).

## Admisiones (`src/admissions/`)

- Las fichas son datos: `form_template` (modelo y versión) → secciones → preguntas → opciones, cargadas por migración. La versión 2 tiene las reales de Daiana (HU-64); los "Datos judiciales" siguen provisorios. Cambiar una pregunta es una versión nueva, sin tocar las anteriores: cada admisión sigue con la suya. El código solo conoce las preguntas con `field`.
- `admission-form.ts` tiene las reglas sin base de datos: qué falta, qué valores se aceptan, cómo se parte el nombre. Las columnas de resumen de `admission` (`full_name` a `ready`) salen siempre de `summaryOf()`.
- Una lista de casillas (`CHOICES`) guarda una fila por casilla: la de la posición N va con `entry` N - 1. Con "Es también el contacto de emergencia" (`GUARDIAN_IS_CONTACT`), el contacto son los datos de la persona a cargo: leerlos con `personalValue()` o `readGroup()`, no con `valueOf()`.
- "Persona judicializada" (`JUDICIAL`) es una pregunta que el front no dibuja: se responde desde los tres puntitos.
- Respuestas: solo se agregan filas y vale la última (trigger). Con el guardado automático hay muchas por pregunta: se lee solo la vigente (`AdmissionAccessService.answers()`). Al asignar, la ficha queda como estaba en `assigned_at` (la "foto").
- Todo cambio pasa por `AdmissionAccessService.change()`: toma la fila y, si choca con un índice único, corre una vez más. Si ya se asignó o cerró: 409 `ADMISSION_CHANGED`.
- El paciente se crea recién al asignar. Un DNI no puede estar en dos admisiones en curso (índice parcial). Si EDIN ya tiene a la persona (`known-person.ts`), pregunta antes de usar sus datos y nunca dice si está en tratamiento.
- El navegador manda solo las respuestas que cambiaron, así dos personas no se pisan.
- Secciones agregadas para una persona (HU-16): `form_section` con `admission_id` en vez de `template_id`. Usar siempre `sectionsOf()` (`form-sections.ts`), nunca `template.sections` directo.
- Ficha del paciente (`patient-form.service.ts`, `/patients/:id/form`): la misma admisión con las últimas respuestas; Admisión sigue viendo la foto. Quién ve cuál: `clinical-records/patient-forms.ts`. Cada cambio toma la fila del paciente, actualiza `person`, `patient` y contactos, y copia los datos personales a sus otras fichas (`patient-data.ts`). DNI y nacimiento los corrige cualquiera que edite la ficha, pero no se pueden vaciar.
- Una sección agregada después de asignar la ven todos los que abren la ficha del paciente; Admisión no, porque sigue viendo la foto.
- Datos de prueba: `prisma/admission-fixtures.ts`.

## Copias (`src/copies/`)

- Una copia es de una sola historia clínica (decidido por Maxi el 28/12): pedido, PDF y rutas van por historia. Nada en ella puede decir que el paciente tiene otras. Las emitidas antes tienen `clinical_record_id` vacío.
- Pedido (HU-28, `copy-requests.service.ts`): uno pendiente por historia (índice parcial). Las 48 horas corren desde `created_at`: nadie escribe la fecha. Quien trata recibe siempre el mismo 409 `COPY_PENDING`, sin decir de quién es el otro. Estados: `PENDING`, `ISSUED`, `CANCELLED`, `DISCARDED`; uno respondido no cambia más (trigger).
- Generar (HU-29, `copies.service.ts`): el PDF se arma antes de la transacción; firma, copia, pedido y registro se guardan juntos. El archivo no se guarda: queda su SHA-256, que es lo que se firma.
- `copy-document.service.ts` junta los datos; `copy-pdf.ts` decide qué va en cada página; `pdf-writer.ts` escribe sobre pdfkit y corta los renglones (mezcla fuentes, emoji incluidos). `markdown.ts` lee lo mismo que `src/lib/markdown.ts` del front: si allá se suma un formato, acá también.
- Las fuentes y el logo están en `src/copies/assets/` y `nest-cli.json` los copia a `dist`.

## Registro general y actividad

- Cada búsqueda del registro general y cada lectura de "Actividad" queda en `activity_log` (sin lo que se buscó), pero no se muestra en "Ver cambios".
- `src/patient-registry/` (HU-21): pide `patients.registry` **y** `records.view_all`. Solo pacientes: quien todavía no lo es está en Admisiones. Cada persona está en una sola pestaña; las reglas y el orden, sin base de datos, en `registry-list.ts`.
- `src/patient-activity/` (HU-32): una acción nueva sobre un paciente se suma a `activity-kinds.ts` y a `src/lib/activity.ts` del front, o no se ve. Las aperturas y los guardados seguidos se juntan al leer; la tabla guarda cada uno.
- Exportar la actividad (`POST /patients/:id/activity/export`): hasta 10.000 cambios y, a diferencia de leerla, usa `record()`: sin su fila en el registro no se entrega nada. El Excel lo arma el front, que es quien escribe las frases.
- `activity_log` y `activity_change` no se editan ni se borran (trigger). Valor anterior y nuevo solo para datos personales (`personal-changes.ts`), nunca para respuestas clínicas.

## Comandos

- `npm run db:up` → Postgres local (docker-compose).
- `npm run start:dev` → back en http://localhost:3000; `GET /health` chequea la base.
- `npm test`, `npm run test:e2e`, `npm run lint`, `npm run typecheck`.
- `npm run db:migrate` → nueva migración tras cambiar `prisma/schema.prisma`.
- `npm run db:seed` → usuarios, pacientes e historias de prueba (`prisma/seed.ts`); también destraba los bloqueados.

## Documentación de Nest y Prisma

- Nest 12 es más nuevo que lo que conocen muchos modelos: https://docs.nestjs.com/llms.txt
- En `.claude/skills/` están las skills oficiales de Nest (las instaló `nest new`). Para Prisma 7: https://www.prisma.io/docs
