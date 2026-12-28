import { createHash, randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import {
  createEvolution,
  createRecord,
  type Signer,
} from '../prisma/clinical-fixtures.js';
import { ActivityLogService } from '../src/activity-log/activity-log.service.js';
import type { ClinicalRecordPage } from '../src/clinical-records/clinical-records.service.js';
import type { PatientPage } from '../src/clinical-records/patients.service.js';
import type { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, PASSWORD, prepareMember, startApp } from './helpers.js';

// HU-28 and HU-29. Own users: e2e-copy-*; every test creates its own patient.
const ANA = 'e2e-copy-ana@edin.test';
const BRUNO = 'e2e-copy-bruno@edin.test';
const DIRECTOR = 'e2e-copy-director@edin.test';
const COORDINATOR = 'e2e-copy-coordinator@edin.test';

type Client = ReturnType<typeof as>;

const REASON = 'La pide la obra social';
const request = (fields: object = {}) => ({
  requester: 'PATIENT',
  reason: REASON,
  ...fields,
});

describe('Copias de la historia clínica (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mail: MemoryMailSender;
  let ana: Signer;
  let bruno: Signer;
  let therapist: Client;
  let other: Client;
  let director: Client;
  let coordinator: Client;

  beforeAll(async () => {
    ({ app, prisma, mail } = await startApp());
    ana = await prepareTherapist(prisma, ANA, 'Ana', '11.111');
    bruno = await prepareTherapist(prisma, BRUNO, 'Bruno', '22.222');
    await prepareMember(prisma, DIRECTOR, ['Dirección'], {
      firstName: 'Marta',
      lastName: 'Ruiz',
    });
    await prepareMember(prisma, COORDINATOR, ['Coordinación']);
    therapist = as(app, await login(app, ANA));
    other = as(app, await login(app, BRUNO));
    director = as(app, await login(app, DIRECTOR));
    coordinator = as(app, await login(app, COORDINATOR));
  });
  afterAll(() => app.close());

  const recordPage = async (id: string, who = therapist) =>
    (await who.get(`/clinical-records/${id}`).expect(200))
      .body as ClinicalRecordPage;
  const patientPage = async (id: string, who = director) =>
    (await who.get(`/patients/${id}`).expect(200)).body as PatientPage;
  const requested = async (record: Parameters<typeof newRecord>[2] = {}) => {
    const r = await newRecord(prisma, ana.userId, record);
    await therapist
      .post(`/clinical-records/${r.id}/copy-requests`, request())
      .expect(204);
    const { copyRequest } = await recordPage(r.id);
    return { ...r, requestId: copyRequest!.id };
  };
  const issue = (recordId: string, body: object, who = director) =>
    who
      .post(`/clinical-records/${recordId}/copies`, {
        ...request(),
        copyRequestId: null,
        ...body,
      })
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
  const code = (res: { body: unknown }) =>
    (JSON.parse((res.body as Buffer).toString()) as { code: string }).code;

  describe('HU-28 · Solicitar copia', () => {
    it('saves the request, shows it to both and mails Dirección', async () => {
      mail.sent.length = 0;
      const r = await requested();
      expect(await recordPage(r.id)).toMatchObject({
        canRequestCopy: true,
        copyRequest: { id: r.requestId },
      });
      const page = await recordPage(r.id, director);
      expect(page.canIssueCopy).toBe(true);
      expect(page.pendingCopy).toMatchObject({
        therapistName: 'Ana Prueba',
        requester: 'PATIENT',
        reason: REASON,
      });
      const { dueAt } = page.pendingCopy!;
      const hours = (Date.parse(dueAt) - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(47.9);
      expect(hours).toBeLessThanOrEqual(48);
      const card = (await patientPage(r.patientId)).clinicalRecords[0]!;
      expect(card.copyDueAt).toBe(dueAt);
      // The therapist is told only about the request they sent.
      expect(await recordPage(r.id)).toMatchObject({
        canIssueCopy: false,
        pendingCopy: null,
      });
      expect(
        (await patientPage(r.patientId, therapist)).clinicalRecords[0],
      ).toMatchObject({ copyDueAt: null });

      const email = await vi.waitFor(() => {
        const found = mail.sent.find((m) => m.to === DIRECTOR);
        expect(found).toBeDefined();
        return found!;
      });
      // Emails leave EDIN: no patient, no reason.
      expect(JSON.stringify(email)).not.toMatch(/Paredes|obra social/);
      expect(email.text).toContain(`/clinical-records/${r.id}`);
      const log = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'copy_requested', patientId: r.patientId },
      });
      expect(log).toMatchObject({ outcome: 'success', details: null });
    });

    it('also with the record closed', async () => {
      const r = await requested({
        closed: { on: daysAgo(3), reason: 'Alta' },
      });
      expect(r.requestId).toBeDefined();
    });

    it('tells what is wrong with each field', async () => {
      const r = await newRecord(prisma, ana.userId);
      const url = `/clinical-records/${r.id}/copy-requests`;
      const empty = await therapist.post(url, { reason: '  ' }).expect(400);
      expect((empty.body as { fields: object }).fields).toMatchObject({
        requester: 'REQUIRED',
        reason: 'REQUIRED',
      });
      await therapist
        .post(url, request({ reason: 'a'.repeat(301) }))
        .expect(400);
    });

    it('only the treating therapist asks, and only one at a time', async () => {
      const r = await newRecord(prisma, ana.userId);
      const url = `/clinical-records/${r.id}/copy-requests`;
      await other.post(url, request()).expect(403);
      await director.post(url, request()).expect(403);
      const results = await Promise.all([
        therapist.post(url, request()),
        therapist.post(url, request()),
      ]);
      expect(results.map((x) => x.status).sort((a, b) => a - b)).toEqual([
        204, 409,
      ]);
      expect(results.find((x) => x.status === 409)!.body).toEqual({
        statusCode: 409,
        code: 'COPY_PENDING',
      });
    });

    it('cancels theirs, once, and can ask again', async () => {
      const r = await requested();
      await other.post(`/copy-requests/${r.requestId}/cancel`).expect(403);
      await director.post(`/copy-requests/${r.requestId}/cancel`).expect(403);
      await therapist.post(`/copy-requests/${r.requestId}/cancel`).expect(204);
      await therapist.post(`/copy-requests/${r.requestId}/cancel`).expect(409);
      expect((await recordPage(r.id)).copyRequest).toBeNull();
      expect((await recordPage(r.id, director)).pendingCopy).toBeNull();
      await therapist
        .post(`/clinical-records/${r.id}/copy-requests`, request())
        .expect(204);
    });

    it('is never deleted nor rewritten', async () => {
      const r = await requested();
      const where = { id: r.requestId };
      await expect(prisma.copyRequest.delete({ where })).rejects.toThrow();
      await expect(
        prisma.copyRequest.update({ where, data: { reason: 'Otro' } }),
      ).rejects.toThrow();
    });
  });

  describe('HU-29 · Exportar historia clínica', () => {
    it('only Dirección discards and makes copies', async () => {
      const r = await requested();
      for (const who of [therapist, coordinator]) {
        await who.post(`/copy-requests/${r.requestId}/discard`).expect(403);
        await who.get(`/clinical-records/${r.id}/copies/signer`).expect(403);
        await issue(r.id, { copyRequestId: r.requestId }, who).expect(403);
      }
      expect(await recordPage(r.id, coordinator)).toMatchObject({
        canIssueCopy: false,
        pendingCopy: null,
      });
      await director.post(`/copy-requests/${r.requestId}/discard`).expect(204);
      await director.post(`/copy-requests/${r.requestId}/discard`).expect(409);
    });

    it('gives the PDF, closes the request and keeps its hash', async () => {
      const r = await requested();
      await createEvolution(prisma, {
        clinicalRecordId: r.id,
        signer: ana,
        sessionDate: daysAgo(5),
        modality: 'IN_PERSON',
        sections: [['Objetivos', 'Hablamos de **todo** 🙂']],
        notes: ['Una aclaración'],
      });
      const res = await issue(r.id, {
        copyRequestId: r.requestId,
      }).expect(200);
      const file = res.body as Buffer;
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('no-store');
      const name = decodeURIComponent(
        /filename\*=UTF-8''(.+)$/.exec(
          res.headers['content-disposition']!,
        )![1]!,
      );
      expect(name).toBe(
        `Historia clínica - Paredes Lucía - Psicología - ${daysAgo(0)}.pdf`,
      );
      expect(file.subarray(0, 5).toString()).toBe('%PDF-');

      const copy = await prisma.issuedCopy.findFirstOrThrow({
        where: { patientId: r.patientId },
        include: { signature: true },
      });
      const sha256 = createHash('sha256').update(file).digest('hex');
      expect(copy).toMatchObject({
        clinicalRecordId: r.id,
        copyRequestId: r.requestId,
        requester: 'PATIENT',
        reason: REASON,
        sha256,
        signature: { signerName: 'Marta Ruiz', contentHash: sha256 },
      });
      expect((await recordPage(r.id, director)).pendingCopy).toBeNull();
      const row = await prisma.copyRequest.findUniqueOrThrow({
        where: { id: r.requestId },
      });
      expect(row.status).toBe('ISSUED');
      // An issued one can't be discarded nor cancelled any more.
      await director.post(`/copy-requests/${r.requestId}/discard`).expect(409);
      await therapist.post(`/copy-requests/${r.requestId}/cancel`).expect(409);
      const log = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'copy_issued', patientId: r.patientId },
      });
      expect(log.details).toMatch(/^HC-\d{4}-\d{4,}$/);
      await expect(
        prisma.issuedCopy.delete({ where: { id: copy.id } }),
      ).rejects.toThrow();
    });

    it('stops if the request is not the one on screen', async () => {
      const r = await requested();
      const res = await issue(r.id, { copyRequestId: null }).expect(409);
      expect(code(res)).toBe('COPY_REQUEST_CHANGED');
      const none = await newRecord(prisma, ana.userId);
      await issue(none.id, { copyRequestId: r.requestId }).expect(409);
      await issue(none.id, {}).expect(200);
    });

    it('a request sent while a copy is signed waits for it', async () => {
      const r = await newRecord(prisma, ana.userId);
      let sent: Promise<unknown> | undefined;
      let answered = false;
      let answeredBeforeCommit: boolean | undefined;
      const log = app.get(ActivityLogService);
      const record = vi
        .spyOn(log, 'record')
        .mockImplementationOnce(async (event, db) => {
          // Everything is checked and signed, but not saved yet.
          sent = therapist
            .post(`/clinical-records/${r.id}/copy-requests`, request())
            .expect(204)
            .then(() => (answered = true));
          await new Promise((done) => setTimeout(done, 300));
          answeredBeforeCommit = answered;
          record.mockRestore();
          await log.record(event, db);
        });
      try {
        await issue(r.id, {}).expect(200);
        await sent;
      } finally {
        record.mockRestore();
      }
      expect(answeredBeforeCommit).toBe(false);
    });

    it('takes having seen the authorization for someone else', async () => {
      const r = await newRecord(prisma, ana.userId);
      const res = await issue(r.id, { requester: 'OTHER' }).expect(400);
      expect(JSON.parse((res.body as Buffer).toString())).toMatchObject({
        fields: { authorizationSeen: 'REQUIRED' },
      });
      await issue(r.id, {
        requester: 'OTHER',
        authorizationSeen: true,
      }).expect(200);
    });

    it('asks for the password after signing in with Google', async () => {
      const r = await newRecord(prisma, ana.userId);
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: DIRECTOR },
      });
      await prisma.session.updateMany({
        where: { userId: user.id },
        data: { passwordVerifiedAt: null },
      });
      const missing = await issue(r.id, {});
      expect(missing.status).toBe(400);
      expect(
        await prisma.issuedCopy.count({ where: { patientId: r.patientId } }),
      ).toBe(0);
      await issue(r.id, { password: PASSWORD }).expect(200);
    });
  });

  it('each record has its own request and its own copy', async () => {
    const r = await requested();
    const area = await prisma.area.findUniqueOrThrow({
      where: { name: 'Psicopedagogía' },
    });
    const second = await createRecord(prisma, {
      patientId: r.patientId,
      therapistId: bruno.userId,
      areaId: area.id,
      openedAt: daysAgo(20),
    });
    const secret = `otra${randomInt(1e9)}`;
    await createEvolution(prisma, {
      clinicalRecordId: second.id,
      signer: bruno,
      sessionDate: daysAgo(2),
      modality: 'IN_PERSON',
      sections: [['Objetivos', secret]],
    });
    // One pending in another area doesn't get in the way.
    await other
      .post(`/clinical-records/${second.id}/copy-requests`, request())
      .expect(204);
    await issue(r.id, { copyRequestId: r.requestId }).expect(200);
    expect((await recordPage(r.id, director)).pendingCopy).toBeNull();
    expect((await recordPage(second.id, director)).pendingCopy).not.toBeNull();

    // Nothing in the copy tells that they are treated in another area.
    const { CopyDocumentService } =
      await import('../src/copies/copy-document.service.js');
    const documents = app.get(CopyDocumentService);
    const own = JSON.stringify(await documents.dossier(r.id));
    expect(own).not.toContain(secret);
    expect(own).not.toContain('Psicopedagogía');
    expect(own).not.toContain('Bruno');
    expect(JSON.stringify(await documents.dossier(second.id))).toContain(
      secret,
    );
  });

  it('leaves out drafts', async () => {
    const r = await newRecord(prisma, ana.userId);
    const secret = `borrador${randomInt(1e9)}`;
    await createEvolution(prisma, {
      clinicalRecordId: r.id,
      signer: ana,
      sessionDate: daysAgo(1),
      modality: 'IN_PERSON',
      sections: [['Objetivos', secret]],
      unsigned: true,
    });
    const { CopyDocumentService } =
      await import('../src/copies/copy-document.service.js');
    const dossier = await app.get(CopyDocumentService).dossier(r.id);
    expect(JSON.stringify(dossier)).not.toContain(secret);
    expect(dossier.legalName).toBe('Lucía Paredes');
  });
});
