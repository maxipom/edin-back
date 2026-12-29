-- HU-64 · The real forms, from the models Daiana sent on 29/11, with shorter
-- titles and grouped by kind of data (HU-14, "Campos de cada sección").
-- Version 2: the admissions already created keep the questions they had.
-- "Datos judiciales" is still provisional. Data, so in Spanish.
INSERT INTO "form_template" ("id", "form", "version") VALUES
  (gen_random_uuid(), 'ADULT', 2),
  (gen_random_uuid(), 'CHILD', 2);

INSERT INTO "form_section" ("id", "template_id", "position", "title", "required", "judicial_only", "group")
SELECT gen_random_uuid(), t."id", s."position", s."title", s."required", s."judicial_only", s."group"::"SectionGroup"
FROM (VALUES
  ('ADULT', 1, 'Datos principales', true, false, NULL),
  ('ADULT', 2, 'Datos judiciales', true, true, NULL),
  ('ADULT', 3, 'Más datos personales', false, false, 'PERSONAL'),
  ('ADULT', 4, 'Red vincular', false, false, 'PERSONAL'),
  ('ADULT', 5, 'Historia vital', false, false, 'PERSONAL'),
  ('ADULT', 6, 'Recursos y desafíos', false, false, 'PERSONAL'),
  ('ADULT', 7, 'Motivo y síntomas', false, false, 'HEALTH'),
  ('ADULT', 8, 'Salud', false, false, 'HEALTH'),
  ('ADULT', 9, 'Antecedentes familiares', false, false, 'HEALTH'),
  ('ADULT', 10, 'Exploración clínica', false, false, 'TREATMENT'),
  ('ADULT', 11, 'Plan de tratamiento', false, false, 'TREATMENT'),
  ('ADULT', 12, 'Registro y documentación', false, false, 'TREATMENT'),
  ('CHILD', 1, 'Datos principales', true, false, NULL),
  ('CHILD', 2, 'Datos judiciales', true, true, NULL),
  ('CHILD', 3, 'Más datos personales', false, false, 'PERSONAL'),
  ('CHILD', 4, 'Personas referentes', false, false, 'PERSONAL'),
  ('CHILD', 5, 'Convivencia y vínculos', false, false, 'PERSONAL'),
  ('CHILD', 6, 'Escuela y vida social', false, false, 'PERSONAL'),
  ('CHILD', 7, 'Recursos y apoyos', false, false, 'PERSONAL'),
  ('CHILD', 8, 'Motivo y evolución', false, false, 'HEALTH'),
  ('CHILD', 9, 'Salud', false, false, 'HEALTH'),
  ('CHILD', 10, 'Desarrollo', false, false, 'HEALTH'),
  ('CHILD', 11, 'Emociones y conducta', false, false, 'HEALTH'),
  ('CHILD', 12, 'Seguridad', false, false, 'HEALTH'),
  ('CHILD', 13, 'Exploración clínica', false, false, 'TREATMENT'),
  ('CHILD', 14, 'Plan de tratamiento', false, false, 'TREATMENT'),
  ('CHILD', 15, 'Registro y documentación', false, false, 'TREATMENT')
) AS s("form", "position", "title", "required", "judicial_only", "group")
JOIN "form_template" t ON t."form"::text = s."form" AND t."version" = 2;

-- "Persona judicializada" isn't a field of the form: it's answered from the
-- menu of the admission ("Agregar datos judiciales").
INSERT INTO "form_question" ("id", "section_id", "position", "heading", "label", "help", "type", "required", "field", "group")
SELECT gen_random_uuid(), s."id", q."position", q."heading", q."label", q."help",
  q."type"::"QuestionType", q."required", q."field"::"QuestionField", q."group"::"QuestionGroup"
FROM (VALUES
  -- ADULT · Datos principales
  ('ADULT', 1, 1, 'Persona', 'Nombre y apellido según documento', NULL, 'SHORT_TEXT', true, 'FULL_NAME', NULL),
  ('ADULT', 1, 2, 'Persona', 'Nombre elegido', NULL, 'SHORT_TEXT', false, 'PREFERRED_NAME', NULL),
  ('ADULT', 1, 3, 'Persona', 'Pronombres', NULL, 'SHORT_TEXT', false, 'PRONOUNS', NULL),
  ('ADULT', 1, 4, 'Persona', 'DNI', NULL, 'SHORT_TEXT', true, 'NATIONAL_ID', NULL),
  ('ADULT', 1, 5, 'Persona', 'Fecha de nacimiento', NULL, 'DATE', true, 'BIRTH_DATE', NULL),
  ('ADULT', 1, 6, 'Persona', 'Celular', NULL, 'SHORT_TEXT', true, 'PHONE', NULL),
  ('ADULT', 1, 7, 'Dónde vive', 'Domicilio', NULL, 'SHORT_TEXT', true, 'ADDRESS', NULL),
  ('ADULT', 1, 8, 'Dónde vive', 'Localidad', NULL, 'SHORT_TEXT', false, 'CITY', NULL),
  ('ADULT', 1, 9, 'Dónde vive', 'Provincia', NULL, 'CHOICE', false, 'PROVINCE', NULL),
  ('ADULT', 1, 10, 'Motivo de consulta', '¿Por qué consulta?', NULL, 'LONG_TEXT', true, 'REASON', NULL),
  ('ADULT', 1, 11, 'Contacto de emergencia', 'Nombre y apellido', NULL, 'SHORT_TEXT', true, 'CONTACT_NAME', 'EMERGENCY_CONTACT'),
  ('ADULT', 1, 12, 'Contacto de emergencia', 'Vínculo', NULL, 'SHORT_TEXT', false, 'CONTACT_RELATIONSHIP', 'EMERGENCY_CONTACT'),
  ('ADULT', 1, 13, 'Contacto de emergencia', 'Celular', NULL, 'SHORT_TEXT', true, 'CONTACT_PHONE', 'EMERGENCY_CONTACT'),
  ('ADULT', 1, 14, 'Contacto de emergencia', 'Domicilio', NULL, 'SHORT_TEXT', true, 'CONTACT_ADDRESS', 'EMERGENCY_CONTACT'),
  ('ADULT', 1, 15, NULL, 'Persona judicializada', NULL, 'YES_NO', false, 'JUDICIAL', NULL),
  -- ADULT · Datos judiciales
  ('ADULT', 2, 1, NULL, 'Carátula del expediente', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('ADULT', 2, 2, NULL, 'Juzgado', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('ADULT', 2, 3, NULL, 'Intervinientes', NULL, 'LONG_TEXT', true, NULL, NULL),
  ('ADULT', 2, 4, NULL, 'La causa está cerrada', NULL, 'CHECKBOX', false, NULL, NULL),
  ('ADULT', 2, 5, NULL, 'Observaciones', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Más datos personales
  ('ADULT', 3, 1, NULL, 'Identidad de género', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 3, 2, NULL, 'Nacionalidad', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 3, 3, NULL, 'Correo electrónico', NULL, 'SHORT_TEXT', false, 'EMAIL', NULL),
  ('ADULT', 3, 4, NULL, 'Canal de contacto preferido', NULL, 'CHOICE', false, NULL, NULL),
  ('ADULT', 3, 5, NULL, 'Código postal', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 3, 6, NULL, 'Cobertura de salud', NULL, 'SHORT_TEXT', false, 'HEALTH_INSURANCE', NULL),
  ('ADULT', 3, 7, NULL, 'Ocupación y situación laboral', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 3, 8, NULL, 'Estudios', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('ADULT', 3, 9, NULL, 'Derivada por', 'Quién la derivó, su contacto y por qué.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Red vincular
  ('ADULT', 4, 1, NULL, 'Con quién vive', 'Nombres o iniciales, edades y vínculos.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 2, NULL, 'Madre, padre o referentes afectivos', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 3, NULL, 'Pareja, amistades y personas de apoyo', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 4, NULL, 'Figuras de cuidado', 'En la infancia, la adolescencia y hoy.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 4, 5, NULL, 'Genograma', 'Tres generaciones, si hace falta.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Historia vital
  ('ADULT', 5, 1, NULL, 'Infancia y adolescencia', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 2, NULL, 'Vínculos de apego', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 3, NULL, 'Vida adulta', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 4, NULL, 'Experiencias difíciles', 'Hasta diez, solo si la persona quiere. No pedir un relato detallado.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 5, 5, NULL, 'Experiencias positivas', 'Recuerdos de seguridad, logro o pertenencia.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Recursos y desafíos
  ('ADULT', 6, 1, NULL, 'Fortalezas, intereses y valores', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 2, NULL, 'Recursos internos', 'Regulación emocional, autocuidado, capacidad de pedir ayuda.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 3, NULL, 'Recursos externos', 'Familia, amistades, trabajo, estudio o comunidad.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 4, NULL, 'Desafíos y necesidades de accesibilidad', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 6, 5, NULL, 'Factores protectores', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Motivo y síntomas
  ('ADULT', 7, 1, NULL, 'Qué le afecta más hoy', 'Qué quiere cambiar y por qué consulta ahora.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 2, NULL, 'Qué espera del tratamiento', 'Objetivos, prioridades y experiencias previas de ayuda.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 3, NULL, 'Mirada de quien la deriva', 'Aparte de lo que cuenta la persona.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 4, NULL, 'Síntomas actuales', 'Frecuencia, intensidad, duración y en qué contextos.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 5, NULL, 'Cómo empezó', 'Desde cuándo, qué lo provocó y qué lo mantiene.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 6, NULL, 'Cuándo mejora y cuándo empeora', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 7, NULL, 'Qué probó hasta ahora', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 8, NULL, 'Vida cotidiana', 'Sueño, alimentación, energía, atención, vínculos, trabajo o estudio.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 7, 9, NULL, 'Seguridad', 'Autolesiones, ideación suicida, violencia, consumo u otros riesgos. Factores protectores y acciones tomadas.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Salud
  ('ADULT', 8, 1, NULL, 'Antecedentes médicos', 'Enfermedades, cirugías, internaciones, dolor persistente o discapacidad.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 2, NULL, 'Controles y profesionales tratantes', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 3, NULL, 'Tratamientos de salud mental anteriores', 'Diagnósticos, internaciones y resultados.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 4, NULL, 'Tratamiento psiquiátrico actual', 'Profesional, frecuencia, medicación y dosis.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 5, NULL, 'Otros tratamientos actuales', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 6, NULL, 'Consumo de alcohol, tabaco u otras sustancias', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 8, 7, NULL, 'Enfermedades infecciosas o eventos de salud pública', 'Por ejemplo, COVID-19, pérdidas o aislamiento.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Antecedentes familiares
  ('ADULT', 9, 1, NULL, 'Salud y salud mental en la familia', 'Diagnósticos informados y parentesco.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 9, 2, NULL, 'Tratamientos, consumos, internaciones o suicidio', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 9, 3, NULL, 'Eventos familiares importantes', 'Separaciones, duelos, mudanzas, conflictos o violencia.', 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Exploración clínica
  ('ADULT', 10, 1, NULL, 'Observaciones clínicas', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 10, 2, NULL, 'Hipótesis inicial y diagnóstico presuntivo', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 10, 3, NULL, 'Mirada transdiagnóstica e informada en trauma', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 10, 4, NULL, 'Modelo integrativo', 'Redes de memoria, creencias y respuestas. Escribilo como hipótesis.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 10, 5, NULL, 'Disociación, estabilidad y preparación', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Plan de tratamiento
  ('ADULT', 11, 1, NULL, 'Objetivos acordados', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 11, 2, NULL, 'Modalidad, frecuencia y abordajes', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 11, 3, NULL, 'Interconsultas', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 11, 4, NULL, 'Plan de seguridad y derivaciones', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 11, 5, NULL, 'Cuándo revisar el plan', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- ADULT · Registro y documentación
  ('ADULT', 12, 1, NULL, 'Fuentes de información', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 12, 2, NULL, 'Documentación recibida', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 12, 3, NULL, 'Información brindada', 'Encuadre, confidencialidad, derechos y disponibilidad.', 'LONG_TEXT', false, NULL, NULL),
  ('ADULT', 12, 4, NULL, 'Consentimiento informado', 'Fecha y modalidad de firma.', 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Datos principales
  ('CHILD', 1, 1, 'Persona', 'Nombre y apellido según documento', NULL, 'SHORT_TEXT', true, 'FULL_NAME', NULL),
  ('CHILD', 1, 2, 'Persona', 'Nombre elegido', NULL, 'SHORT_TEXT', false, 'PREFERRED_NAME', NULL),
  ('CHILD', 1, 3, 'Persona', 'Pronombres', NULL, 'SHORT_TEXT', false, 'PRONOUNS', NULL),
  ('CHILD', 1, 4, 'Persona', 'DNI', NULL, 'SHORT_TEXT', true, 'NATIONAL_ID', NULL),
  ('CHILD', 1, 5, 'Persona', 'Fecha de nacimiento', NULL, 'DATE', true, 'BIRTH_DATE', NULL),
  ('CHILD', 1, 6, 'Persona a cargo', 'Nombre y apellido', NULL, 'SHORT_TEXT', true, 'GUARDIAN_NAME', 'LEGAL_GUARDIAN'),
  ('CHILD', 1, 7, 'Persona a cargo', 'Vínculo', NULL, 'SHORT_TEXT', true, 'GUARDIAN_RELATIONSHIP', 'LEGAL_GUARDIAN'),
  ('CHILD', 1, 8, 'Persona a cargo', 'Celular', NULL, 'SHORT_TEXT', true, 'GUARDIAN_PHONE', 'LEGAL_GUARDIAN'),
  ('CHILD', 1, 9, 'Persona a cargo', 'DNI', NULL, 'SHORT_TEXT', false, 'GUARDIAN_NATIONAL_ID', 'LEGAL_GUARDIAN'),
  ('CHILD', 1, 10, 'Persona a cargo', 'Es también el contacto de emergencia', NULL, 'CHECKBOX', false, 'GUARDIAN_IS_CONTACT', NULL),
  ('CHILD', 1, 11, 'Contacto de emergencia', 'Nombre y apellido', NULL, 'SHORT_TEXT', true, 'CONTACT_NAME', 'EMERGENCY_CONTACT'),
  ('CHILD', 1, 12, 'Contacto de emergencia', 'Vínculo', NULL, 'SHORT_TEXT', false, 'CONTACT_RELATIONSHIP', 'EMERGENCY_CONTACT'),
  ('CHILD', 1, 13, 'Contacto de emergencia', 'Celular', NULL, 'SHORT_TEXT', true, 'CONTACT_PHONE', 'EMERGENCY_CONTACT'),
  ('CHILD', 1, 14, 'Contacto de emergencia', 'Domicilio', NULL, 'SHORT_TEXT', true, 'CONTACT_ADDRESS', 'EMERGENCY_CONTACT'),
  ('CHILD', 1, 15, 'Dónde vive', 'Domicilio', NULL, 'SHORT_TEXT', true, 'ADDRESS', NULL),
  ('CHILD', 1, 16, 'Dónde vive', 'Localidad', NULL, 'SHORT_TEXT', false, 'CITY', NULL),
  ('CHILD', 1, 17, 'Dónde vive', 'Provincia', NULL, 'CHOICE', false, 'PROVINCE', NULL),
  ('CHILD', 1, 18, 'Motivo de consulta', '¿Por qué consulta?', NULL, 'LONG_TEXT', true, 'REASON', NULL),
  ('CHILD', 1, 19, NULL, 'Persona judicializada', NULL, 'YES_NO', false, 'JUDICIAL', NULL),
  -- CHILD · Datos judiciales
  ('CHILD', 2, 1, NULL, 'Carátula del expediente', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('CHILD', 2, 2, NULL, 'Juzgado', NULL, 'SHORT_TEXT', true, NULL, NULL),
  ('CHILD', 2, 3, NULL, 'Intervinientes', NULL, 'LONG_TEXT', true, NULL, NULL),
  ('CHILD', 2, 4, NULL, 'La causa está cerrada', NULL, 'CHECKBOX', false, NULL, NULL),
  ('CHILD', 2, 5, NULL, 'Observaciones', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Más datos personales
  ('CHILD', 3, 1, NULL, 'Identidad de género', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 3, 2, NULL, 'Nacionalidad', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 3, 3, NULL, 'Domicilio actual, si es otro', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 3, 4, NULL, 'Correo electrónico', NULL, 'SHORT_TEXT', false, 'EMAIL', NULL),
  ('CHILD', 3, 5, NULL, 'Celular propio', NULL, 'SHORT_TEXT', false, 'PHONE', NULL),
  ('CHILD', 3, 6, NULL, 'Cobertura de salud', NULL, 'SHORT_TEXT', false, 'HEALTH_INSURANCE', NULL),
  ('CHILD', 3, 7, NULL, 'Escuela y curso', NULL, 'SHORT_TEXT', false, NULL, NULL),
  ('CHILD', 3, 8, NULL, 'Cómo prefiere que nos dirijamos', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 3, 9, NULL, 'Qué se puede compartir con la familia y con terceros', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Personas referentes
  ('CHILD', 4, 1, NULL, 'Otras personas referentes', 'Hasta dos más: nombre, vínculo, DNI, celular, correo y domicilio.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 4, 2, NULL, 'Responsabilidad parental, tutela o guarda', 'De cada persona, con la documentación.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 4, 3, NULL, 'Quién puede recibir información clínica', 'Alcance y fundamento.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 4, 4, NULL, 'Acuerdos de cuidado y restricciones judiciales', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Convivencia y vínculos
  ('CHILD', 5, 1, NULL, 'Con quién vive', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 5, 2, NULL, 'Vínculos importantes y cambios', 'Familia, comunidad, mascotas, mudanzas, separaciones o duelos.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 5, 3, NULL, 'Cuidados, límites y acuerdos de crianza', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 5, 4, NULL, 'Relación entre las personas adultas', 'Conflictos, violencia presenciada o medidas de protección.', 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Escuela y vida social
  ('CHILD', 6, 1, NULL, 'Trayectoria escolar', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 6, 2, NULL, 'Vínculos con pares', 'Pertenencia, amistades, exclusión o acoso.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 6, 3, NULL, 'Contacto con la escuela', 'Autorizaciones y límites.', 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Recursos y apoyos
  ('CHILD', 7, 1, NULL, 'Fortalezas y estrategias que ya funcionan', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 7, 2, NULL, 'Recursos de la familia y apoyos que necesita', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Motivo y evolución
  ('CHILD', 8, 1, NULL, 'Motivo según la familia', 'Aclarar quién informa.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 8, 2, NULL, 'Derivada por', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 8, 3, NULL, 'Inicio y evolución', 'Frecuencia, duración, contextos y hechos recientes.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 8, 4, NULL, 'Qué probaron y qué esperan', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Salud
  ('CHILD', 9, 1, NULL, 'Condiciones médicas', 'Enfermedades, cirugías, alergias, audición, visión y controles.', 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 9, 2, NULL, 'Medicación actual', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 9, 3, NULL, 'Antecedentes familiares', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 9, 4, NULL, 'Tratamientos anteriores y actuales', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Desarrollo
  ('CHILD', 10, 1, NULL, 'Gestación y nacimiento', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 2, NULL, 'Alimentación y crecimiento', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 3, NULL, 'Desarrollo motor y autonomía', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 4, NULL, 'Comunicación y lenguaje', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 5, NULL, 'Control de esfínteres', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 6, NULL, 'Sueño y descanso', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 7, NULL, 'Salud corporal y sexualidad integral', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 8, NULL, 'Juego, intereses y participación', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 10, 9, NULL, 'Perfil sensorial y neurodesarrollo', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Emociones y conducta
  ('CHILD', 11, 1, NULL, 'Marcá lo que aparezca', NULL, 'CHOICES', false, NULL, NULL),
  ('CHILD', 11, 2, NULL, 'Descripción y contexto', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Seguridad
  ('CHILD', 12, 1, NULL, 'Riesgo actual y factores protectores', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 12, 2, NULL, 'Medidas acordadas', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Exploración clínica
  ('CHILD', 13, 1, NULL, 'Observaciones de la entrevista', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 13, 2, NULL, 'Hipótesis', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 13, 3, NULL, 'Diagnóstico presuntivo', 'Puede quedar pendiente.', 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Plan de tratamiento
  ('CHILD', 14, 1, NULL, 'Objetivos acordados', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 14, 2, NULL, 'Intervenciones', NULL, 'CHOICES', false, NULL, NULL),
  ('CHILD', 14, 3, NULL, 'Modelo, frecuencia y seguimiento', NULL, 'LONG_TEXT', false, NULL, NULL),
  -- CHILD · Registro y documentación
  ('CHILD', 15, 1, NULL, 'Consentimiento informado', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 15, 2, NULL, 'Asentimiento y participación', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 15, 3, NULL, 'Documentación de representación o cuidado', NULL, 'LONG_TEXT', false, NULL, NULL),
  ('CHILD', 15, 4, NULL, 'Confidencialidad y restricciones de comunicación', NULL, 'LONG_TEXT', false, NULL, NULL)
) AS q("form", "section", "position", "heading", "label", "help", "type", "required", "field", "group")
JOIN "form_template" t ON t."form"::text = q."form" AND t."version" = 2
JOIN "form_section" s ON s."template_id" = t."id" AND s."position" = q."section";

INSERT INTO "form_option" ("id", "question_id", "position", "label")
SELECT gen_random_uuid(), q."id", o."position", o."label"
FROM (VALUES
  ('Provincia', ARRAY[
    'CABA', 'Buenos Aires', 'Catamarca', 'Chaco', 'Chubut', 'Córdoba', 'Corrientes',
    'Entre Ríos', 'Formosa', 'Jujuy', 'La Pampa', 'La Rioja', 'Mendoza', 'Misiones',
    'Neuquén', 'Río Negro', 'Salta', 'San Juan', 'San Luis', 'Santa Cruz', 'Santa Fe',
    'Santiago del Estero', 'Tierra del Fuego', 'Tucumán'
  ]),
  ('Canal de contacto preferido', ARRAY[
    'WhatsApp', 'Llamada', 'Correo'
  ]),
  ('Marcá lo que aparezca', ARRAY[
    'Ansiedad, miedo o evitación', 'Estado de ánimo, irritabilidad o autoestima',
    'Atención, impulsividad o inquietud', 'Conductas repetitivas o necesidades sensoriales',
    'Desregulación, oposición o agresión', 'Sueño, alimentación o molestias corporales',
    'Desconexión o disociación', 'Autolesiones, ideas de muerte o conductas de riesgo',
    'Consumos o riesgos en internet', 'Violencia, maltrato, negligencia o abuso'
  ]),
  ('Intervenciones', ARRAY[
    'Psicoterapia individual', 'Orientación familiar', 'Evaluación neurocognitiva',
    'Interconsulta médica o psiquiátrica', 'Articulación escolar'
  ])
) AS list("question", "labels")
CROSS JOIN LATERAL unnest(list."labels") WITH ORDINALITY AS o("label", "position")
JOIN "form_question" q ON q."label" = list."question" AND q."type" IN ('CHOICE', 'CHOICES')
JOIN "form_section" s ON s."id" = q."section_id"
JOIN "form_template" t ON t."id" = s."template_id" AND t."version" = 2;
