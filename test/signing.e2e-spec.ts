import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { createEvolution, type Signer } from '../prisma/clinical-fixtures.js';
import { ActivityLogService } from '../src/activity-log/activity-log.service.js';
import type { ClinicalRecordPage } from '../src/clinical-records/clinical-records.service.js';
import type { SavedDraft } from '../src/clinical-records/drafts.service.js';
import {
  evolutionHash,
  noteHash,
} from '../src/clinical-records/evolution-content.js';
import type { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  as,
  daysAgo,
  newRecord,
  prepareTherapist,
} from './clinical-helpers.js';
import { login, PASSWORD, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-sign-*@edin.test; every test creates its own patient and record.
const THERAPIST = 'e2e-sign-therapist@edin.test';
const OTHER = 'e2e-sign-other@edin.test';
const DIRECTOR = 'e2e-sign-director@edin.test';

describe('Firma · HU-26 and HU-27 (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mail: MemoryMailSender;
  let ana: Signer;
  let therapist: ReturnType<typeof as>;
  let other: ReturnType<typeof as>;
  let director: ReturnType<typeof as>;

  beforeAll(async () => {
    ({ app, prisma, mail } = await startApp());
    ana = await prepareTherapist(prisma, THERAPIST, 'Ana', '12.345');
    await prepareTherapist(prisma, OTHER, 'Bruno', '54.321');
    await prepareMember(prisma, DIRECTOR, ['Dirección']);
    other = as(app, await login(app, OTHER));
    director = as(app, await login(app, DIRECTOR));
  });

  beforeEach(async () => {
    await prisma.user.update({
      where: { id: ana.userId },
      data: { signingFailedAttempts: 0, signingLockedAt: null },
    });
    therapist = as(app, await login(app, THERAPIST));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  /** As if Ana had come in with Google: that session never saw a password. */
  const cameInWithGoogle = () =>
    prisma.session.updateMany({
      where: { userId: ana.userId, endedAt: null },
      data: { passwordVerifiedAt: null },
    });

  const newDraft = async (text = 'Trabajamos respiración') => {
    const record = await newRecord(prisma, ana.userId);
    const path = `/clinical-records/${record.id}`;
    const res = await therapist
      .post(`${path}/drafts`, {
        format: 'INTEGRATIVE',
        modality: 'IN_PERSON',
        sessionDate: daysAgo(1),
        texts: [text, '', '', ''],
      })
      .expect(201);
    const draft = res.body as SavedDraft;
    return { record, path, draft, sign: `${path}/drafts/${draft.id}/sign` };
  };

  const signatureOf = async (evolutionId: string) =>
    (
      await prisma.evolution.findUniqueOrThrow({
        where: { id: evolutionId },
        include: { signature: true },
      })
    ).signature;

  describe('HU-26 · Firmar evolución', () => {
    it('shows who signs, without a password (criteria 1 and 9)', async () => {
      const { path } = await newDraft();
      const res = await therapist.get(`${path}/signer`).expect(200);
      expect(res.body).toEqual({
        name: 'Ana Prueba',
        role: 'Terapeuta',
        licenseNumber: '12.345',
        passwordRequired: false,
        paused: false,
        maskedEmail: 'e2***@edin.test',
      });
    });

    it('signs with the server’s time, the data of the moment and the hash (criteria 5, 6 and 7)', async () => {
      const { record, path, draft, sign } = await newDraft();
      const before = Date.now();
      await therapist.post(sign, { version: 1 }).expect(204);
      const signature = await signatureOf(draft.id);
      expect(signature).toMatchObject({
        signerId: ana.personId,
        signerName: 'Ana Prueba',
        signerRole: 'Terapeuta',
        licenseNumber: '12.345',
        method: 'SESSION',
        contentHash: evolutionHash({
          id: draft.id,
          clinicalRecordId: record.id,
          sessionDate: daysAgo(1),
          modality: 'IN_PERSON',
          format: 'INTEGRATIVE',
          sections: [
            { title: 'Objetivos de la sesión', text: 'Trabajamos respiración' },
            { title: 'Intervención', text: '' },
            { title: 'Episodios significativos', text: '' },
            { title: 'Cierre, sugerencias e indicaciones', text: '' },
          ],
        }),
      });
      expect(signature!.signedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(signature!.ip).toBeTruthy();

      const page = (await therapist.get(path).expect(200))
        .body as ClinicalRecordPage;
      expect(page).toMatchObject({ evolutionCount: 1, draft: null });
      expect(page.evolutions[0]).toMatchObject({
        id: draft.id,
        signerName: 'Ana Prueba',
      });
      const log = await prisma.activityLog.findFirstOrThrow({
        where: { action: 'evolution_signed', entityId: draft.id },
      });
      expect(log).toMatchObject({
        outcome: 'success',
        patientId: record.patientId,
        clinicalRecordId: record.id,
        details: null,
      });
    });

    it('a later change of name or license doesn’t touch what was signed (criterion 6)', async () => {
      const { draft, sign } = await newDraft();
      await therapist.post(sign, { version: 1 }).expect(204);
      await prisma.user.update({
        where: { id: ana.userId },
        data: { licenseNumber: '99.999' },
      });
      expect(await signatureOf(draft.id)).toMatchObject({
        licenseNumber: '12.345',
      });
      await prisma.user.update({
        where: { id: ana.userId },
        data: { licenseNumber: '12.345' },
      });
    });

    it('two clicks sign once (criterion 10)', async () => {
      const { draft, sign } = await newDraft();
      const results = await Promise.all([
        therapist.post(sign, { version: 1 }),
        therapist.post(sign, { version: 1 }),
      ]);
      expect(results.map((r) => r.status)).toEqual([204, 204]);
      expect(
        await prisma.activityLog.count({
          where: { action: 'evolution_signed', entityId: draft.id },
        }),
      ).toBe(1);
    });

    it('without the activity log there is no signature (criterion 7)', async () => {
      const { draft, sign } = await newDraft();
      const log = app.get(ActivityLogService);
      vi.spyOn(log, 'record').mockRejectedValue(new Error('log down'));
      const signatures = await prisma.signature.count({
        where: { signerId: ana.personId },
      });
      await therapist.post(sign, { version: 1 }).expect(500);
      vi.restoreAllMocks();
      expect(await signatureOf(draft.id)).toBeNull();
      expect(
        await prisma.signature.count({ where: { signerId: ana.personId } }),
      ).toBe(signatures);
      await therapist.post(sign, { version: 1 }).expect(204);
    });

    it('signs only the version on screen, with something written (criterion 11)', async () => {
      const { path, draft, sign } = await newDraft();
      const empty = {
        format: 'INTEGRATIVE',
        modality: 'IN_PERSON',
        texts: ['', ' ', '', ''],
        version: 1,
      };
      await therapist.patch(`${path}/drafts/${draft.id}`, empty).expect(200);
      const stale = await therapist.post(sign, { version: 1 }).expect(409);
      expect(stale.body).toMatchObject({ code: 'DRAFT_CHANGED' });
      const blank = await therapist.post(sign, { version: 2 }).expect(400);
      expect(blank.body).toMatchObject({ fields: { texts: 'REQUIRED' } });
    });

    it('nobody else signs it, nor learns the password is wrong', async () => {
      const { path, sign } = await newDraft();
      for (const who of [other, director]) {
        await who.post(sign, { version: 1 }).expect(403);
        await who.get(`${path}/signer`).expect(403);
      }
    });

    it('with Google asks for the password once per session (criterion 9)', async () => {
      const first = await newDraft();
      const second = await newDraft();
      await cameInWithGoogle();
      const signer = await therapist.get(`${first.path}/signer`).expect(200);
      expect(signer.body).toMatchObject({ passwordRequired: true });
      const missing = await therapist
        .post(first.sign, { version: 1 })
        .expect(400);
      expect(missing.body).toMatchObject({ fields: { password: 'REQUIRED' } });
      await therapist
        .post(first.sign, { version: 1, password: PASSWORD })
        .expect(204);
      expect(await signatureOf(first.draft.id)).toMatchObject({
        method: 'PASSWORD',
      });
      await therapist.post(second.sign, { version: 1 }).expect(204);
      expect(await signatureOf(second.draft.id)).toMatchObject({
        method: 'SESSION',
      });
    });

    it('five wrong passwords pause signing, not the session (criteria 3 and 4)', async () => {
      const start = new Date();
      const { path, draft, sign } = await newDraft();
      await cameInWithGoogle();
      for (const attemptsLeft of [4, 3, 2, 1]) {
        const res = await therapist
          .post(sign, { version: 1, password: 'nope' })
          .expect(400);
        expect(res.body).toMatchObject({
          fields: { password: 'INCORRECT' },
          attemptsLeft,
        });
      }
      const fifth = await therapist
        .post(sign, { version: 1, password: 'nope' })
        .expect(423);
      expect(fifth.body).toMatchObject({
        code: 'SIGNING_PAUSED',
        email: 'e2***@edin.test',
      });
      // Not even with the right one, nor from a session with password.
      await therapist
        .post(sign, { version: 1, password: PASSWORD })
        .expect(423);
      await therapist.get(path).expect(200);
      therapist = as(app, await login(app, THERAPIST));
      await therapist.post(sign, { version: 1 }).expect(423);
      const signer = await therapist.get(`${path}/signer`).expect(200);
      expect(signer.body).toMatchObject({ paused: true });
      expect(await signatureOf(draft.id)).toBeNull();
      expect(
        await prisma.activityLog.count({
          where: {
            entityId: ana.userId,
            action: { in: ['signing_failed', 'signing_paused'] },
            occurredAt: { gte: start },
          },
        }),
      ).toBe(6);

      // A new password brings signing back.
      await therapist.post('/password-reset/me').expect(202);
      const token = /reset-password\/([\w-]+)/.exec(
        mail.sent.at(-1)!.text,
      )![1]!;
      await therapist
        .post(`/password-reset/${token}`, { password: `${PASSWORD}-new` })
        .expect(200);
      await therapist.post(sign, { version: 1 }).expect(204);
      await prepareTherapist(prisma, THERAPIST, 'Ana', '12.345');
    });

    it('wrong passwords all at once don’t get more than five tries', async () => {
      const { sign } = await newDraft();
      await cameInWithGoogle();
      const results = await Promise.all(
        Array.from({ length: 9 }, () =>
          therapist.post(sign, { version: 1, password: 'nope' }),
        ),
      );
      expect(results.filter((r) => r.status === 400)).toHaveLength(4);
      expect(results.filter((r) => r.status === 423)).toHaveLength(5);
    });
  });

  describe('HU-27 · Nota aclaratoria', () => {
    const signedEvolution = async (closed = false) => {
      const record = await newRecord(
        prisma,
        ana.userId,
        closed ? { closed: { on: daysAgo(2), reason: 'Alta' } } : {},
      );
      const evolution = await createEvolution(prisma, {
        clinicalRecordId: record.id,
        signer: ana,
        sessionDate: daysAgo(10),
        modality: 'IN_PERSON',
        sections: [['Intervención', 'Algo']],
      });
      const path = `/clinical-records/${record.id}`;
      return {
        record,
        evolution,
        path,
        notes: `${path}/evolutions/${evolution.id}/notes`,
      };
    };

    it('signs the note, below the evolution, which doesn’t change (criteria 2, 5 and 6)', async () => {
      const { record, evolution, path, notes } = await signedEvolution();
      const note = { id: randomUUID(), text: '  Donde dice 3,\ndebe decir 5 ' };
      const res = await therapist.post(notes, note).expect(201);
      expect(res.body).toMatchObject({
        id: note.id,
        text: 'Donde dice 3,\ndebe decir 5',
        signerName: 'Ana Prueba',
        signerRole: null,
      });
      // Again, because the answer got lost: still one.
      await therapist.post(notes, note).expect(201);
      const page = (await therapist.get(path).expect(200))
        .body as ClinicalRecordPage;
      expect(page.evolutions[0]!.notes).toEqual([res.body]);
      const row = await prisma.clarificationNote.findUniqueOrThrow({
        where: { id: note.id },
        include: { signature: true },
      });
      expect(row.signature.contentHash).toBe(
        noteHash({ id: note.id, evolutionId: evolution.id, text: row.text }),
      );
      const logs = await prisma.activityLog.findMany({
        where: { clinicalRecordId: record.id, entity: 'clarification_note' },
      });
      expect(logs).toHaveLength(1);
      expect(JSON.stringify(logs)).not.toContain('debe decir');
    });

    it('needs text, and at most 10,000 characters', async () => {
      const { notes } = await signedEvolution();
      for (const [text, error] of [
        ['  \n ', 'REQUIRED'],
        ['x'.repeat(10_001), 'TOO_LONG'],
      ]) {
        const res = await therapist
          .post(notes, { id: randomUUID(), text })
          .expect(400);
        expect(res.body).toMatchObject({ fields: { text: error } });
      }
    });

    it('not on a draft, nor on another record’s evolution', async () => {
      const { path, draft } = await newDraft();
      const { evolution } = await signedEvolution();
      for (const id of [draft.id, evolution.id]) {
        await therapist
          .post(`${path}/evolutions/${id}/notes`, {
            id: randomUUID(),
            text: 'x',
          })
          .expect(404);
      }
    });

    it('only the treating therapist, and only while it is open', async () => {
      const open = await signedEvolution();
      const body = () => ({ id: randomUUID(), text: 'Aclaración' });
      await director.post(open.notes, body()).expect(403);
      await other.post(open.notes, body()).expect(403);

      const closed = await signedEvolution(true);
      const late = await therapist.post(closed.notes, body()).expect(409);
      expect(late.body).toMatchObject({ code: 'RECORD_CLOSED' });
      await therapist.get(`${closed.path}/signer`).expect(409);
      await director.post(closed.notes, body()).expect(403);

      // Saved, the answer got lost and the record was closed meanwhile.
      const note = body();
      await therapist.post(open.notes, note).expect(201);
      await prisma.clinicalRecord.update({
        where: { id: open.record.id },
        data: { closedAt: new Date() },
      });
      await therapist.post(open.notes, note).expect(201);
      await therapist.post(open.notes, body()).expect(409);
      const page = await director.get(closed.path).expect(200);
      expect(page.body).toMatchObject({ canAddNote: false });
    });
  });
});
