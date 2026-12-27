import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  createPatient,
  createRecord,
  type RecordInput,
  type Signer,
} from '../prisma/clinical-fixtures.js';
import { centerDay } from '../src/clinical-records/clinical-dates.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { prepareMember } from './helpers.js';

/** "YYYY-MM-DD", n days before today in Buenos Aires. */
export const daysAgo = (n: number) =>
  centerDay(new Date(Date.now() - n * 24 * 60 * 60_000));

/** Requests as one signed-in person. */
export const as = (app: INestApplication<App>, cookie: string) => ({
  get: (path: string) =>
    request(app.getHttpServer()).get(path).set('Cookie', cookie),
  post: (path: string, body: object = {}) =>
    request(app.getHttpServer()).post(path).set('Cookie', cookie).send(body),
  patch: (path: string, body: object) =>
    request(app.getHttpServer()).patch(path).set('Cookie', cookie).send(body),
  put: (path: string, body: object) =>
    request(app.getHttpServer()).put(path).set('Cookie', cookie).send(body),
  delete: (path: string) =>
    request(app.getHttpServer()).delete(path).set('Cookie', cookie),
});

/** A therapist with a license, ready to sign fixtures too. */
export async function prepareTherapist(
  prisma: PrismaService,
  email: string,
  firstName: string,
  licenseNumber: string,
  roles = ['Terapeuta'],
): Promise<Signer> {
  const user = await prepareMember(prisma, email, roles, {
    firstName,
    lastName: 'Prueba',
  });
  await prisma.user.update({
    where: { id: user.id },
    data: { licenseNumber },
  });
  return {
    userId: user.id,
    personId: user.personId,
    name: `${firstName} Prueba`,
    licenseNumber,
  };
}

/** A new patient with one record in Psicología: each test uses its own. */
export async function newRecord(
  prisma: PrismaService,
  therapistId: string,
  record: Partial<RecordInput> = {},
) {
  const [area, patient] = await Promise.all([
    prisma.area.findUniqueOrThrow({ where: { name: 'Psicología' } }),
    createPatient(prisma, { firstName: 'Lucía', lastName: 'Paredes' }),
  ]);
  return createRecord(prisma, {
    patientId: patient.id,
    therapistId,
    areaId: area.id,
    openedAt: '2026-03-10',
    ...record,
  });
}
