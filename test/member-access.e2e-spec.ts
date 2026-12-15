import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { Member } from '../src/team/member.js';
import { login, PASSWORD, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-access-*@edin.test.
const DIRECTOR = 'e2e-access-director@edin.test';
const MEMBER = 'e2e-access-member@edin.test';

describe('Team · disable, enable, cancel invitation (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();
  let director: string;
  let directorId: string;
  let therapistRoleId: string;
  let counter = 0;

  const post = (path: string, body?: object) =>
    request(app.getHttpServer()).post(path).set('Cookie', director).send(body);

  /** Token from the "Ingresar a EDIN" button of the last email. */
  const lastToken = () =>
    /\/invitation\/([\w-]+)/.exec(mail.sent.at(-1)!.text)![1]!;

  beforeAll(async () => {
    ({ app, prisma } = await startApp(mail));
    ({ id: therapistRoleId } = await prisma.role.findUniqueOrThrow({
      where: { name: 'Terapeuta' },
    }));
    ({ id: directorId } = await prepareMember(prisma, DIRECTOR, ['Dirección']));
    director = await login(app, DIRECTOR);
  });

  afterAll(async () => {
    await app.close();
  });

  it('disabling ends their sessions and blocks login; enabling gives it back (criteria 4 and 7)', async () => {
    const { id } = await prepareMember(prisma, MEMBER, ['Terapeuta']);
    const memberCookie = await login(app, MEMBER);

    const disabled = await post(`/team/members/${id}/disable`).expect(200);
    expect(disabled.body.status).toBe('DISABLED');
    expect(disabled.body.disabledAt).not.toBeNull();

    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', memberCookie)
      .expect(401);
    const refused = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: MEMBER, password: PASSWORD })
      .expect(401);
    expect(refused.body.code).toBe('USER_DISABLED');
    await post(`/team/members/${id}/disable`).expect(409);

    const enabled = await post(`/team/members/${id}/enable`).expect(200);
    expect(enabled.body).toMatchObject({
      status: 'ACTIVE',
      disabledAt: null,
      roles: ['Terapeuta'],
    });
    await login(app, MEMBER);

    const actions = await prisma.activityLog.findMany({
      where: {
        entityId: id,
        action: { in: ['member_disabled', 'member_enabled'] },
      },
      orderBy: { occurredAt: 'asc' },
    });
    expect(actions.map((a) => a.action).slice(-2)).toEqual([
      'member_disabled',
      'member_enabled',
    ]);
  });

  it('nobody disables themselves (criterion 1)', async () => {
    const res = await post(`/team/members/${directorId}/disable`).expect(409);
    expect(res.body.code).toBe('SELF');
  });

  it('cancelling an invitation kills the link, takes them off Equipo and frees the email (criteria 8 and 9)', async () => {
    const email = `e2e-access-invited-${Date.now()}-${counter++}@edin.test`;
    const invite = (firstName: string) =>
      post('/team/invitations', {
        firstName,
        lastName: 'Invitada',
        email,
        roleIds: [therapistRoleId],
        areaIds: [],
      });
    const created = await invite('Primera').expect(201);
    const userId = created.body.userId as string;
    const token = lastToken();
    await request(app.getHttpServer()).get(`/invitations/${token}`).expect(200);

    await post(`/team/members/${userId}/invitation/cancel`).expect(204);
    await request(app.getHttpServer()).get(`/invitations/${token}`).expect(410);
    const list = await request(app.getHttpServer())
      .get('/team/members')
      .set('Cookie', director)
      .expect(200);
    expect((list.body as Member[]).some((m) => m.userId === userId)).toBe(
      false,
    );
    await request(app.getHttpServer())
      .get(`/team/members/${userId}`)
      .set('Cookie', director)
      .expect(404);
    await post(`/team/members/${userId}/invitation/cancel`).expect(404);

    // Invited again: same row, new data, a working link.
    const again = await invite('Segunda').expect(201);
    expect(again.body).toMatchObject({
      userId,
      firstName: 'Segunda',
      status: 'INVITATION_PENDING',
    });
    await request(app.getHttpServer())
      .get(`/invitations/${lastToken()}`)
      .expect(200);

    const log = await prisma.activityLog.findFirst({
      where: { entityId: userId, action: 'invitation_cancelled' },
    });
    expect(log).not.toBeNull();
  });

  it('someone who already joined has no invitation to cancel', async () => {
    const { id } = await prepareMember(prisma, MEMBER, ['Terapeuta']);
    const res = await post(`/team/members/${id}/invitation/cancel`).expect(409);
    expect(res.body.code).toBe('NOT_PENDING');
  });
});
