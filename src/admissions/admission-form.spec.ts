import { randomUUID } from 'node:crypto';
import {
  admissionName,
  Answers,
  type Question,
  readValue,
  type Section,
  splitFullName,
  statusOf,
  summaryOf,
} from './admission-form.js';

const question = (label: string, extra: Partial<Question> = {}): Question => ({
  id: label,
  sectionId: 's',
  position: 0,
  label,
  help: null,
  type: 'SHORT_TEXT',
  required: false,
  field: null,
  group: null,
  heading: null,
  options: [],
  ...extra,
});

const section = (
  questions: Question[],
  extra: Partial<Section> = {},
): Section => ({
  id: randomUUID(),
  templateId: 't',
  admissionId: null,
  createdById: null,
  createdAt: new Date(0),
  removedAt: null,
  removedById: null,
  position: 1,
  title: 'Section',
  indexTitle: null,
  required: false,
  judicialOnly: false,
  group: null,
  questions,
  ...extra,
});

const answer = (questionId: string, value: string | null, entry = 0) => ({
  questionId,
  entry,
  value,
});

describe('splitFullName', () => {
  it.each([
    ['Lucía Paredes', 'Lucía', 'Paredes'],
    ['Ana María Gómez', 'Ana María', 'Gómez'],
    ['Ana María Gómez Paz', 'Ana María', 'Gómez Paz'],
    ['Juan de la Cruz', 'Juan', 'de la Cruz'],
    ['María del Carmen López', 'María del Carmen', 'López'],
    ['  Lucía   Paredes ', 'Lucía', 'Paredes'],
  ])('%s', (full, firstName, lastName) => {
    expect(splitFullName(full)).toEqual({ firstName, lastName });
  });
});

describe('admissionName', () => {
  it('uses the chosen name with the last name', () => {
    expect(
      admissionName({ fullName: 'Martina Ibarra', preferredName: 'Martu' }),
    ).toBe('Martu Ibarra');
  });
});

describe('Answers', () => {
  it('keeps the latest of each question; null leaves it blank', () => {
    const answers = new Answers([
      answer('a', 'one'),
      answer('a', 'two'),
      answer('b', 'x'),
      answer('b', null),
    ]);
    expect(answers.get('a')).toBe('two');
    expect(answers.get('b')).toBeNull();
  });
});

describe('statusOf', () => {
  const required = section([question('a', { required: true }), question('b')], {
    required: true,
  });
  const optional = section([question('a'), question('b')]);

  it('a required section says what is missing', () => {
    expect(statusOf(required, new Answers([]))).toEqual({
      missing: 1,
      started: false,
    });
    // The optional ones don't count.
    expect(statusOf(required, new Answers([answer('b', 'x')]))).toEqual({
      missing: 1,
      started: true,
    });
    expect(statusOf(required, new Answers([answer('a', 'x')]))).toEqual({
      missing: 0,
      started: true,
    });
  });

  it('an optional section never lacks anything', () => {
    expect(statusOf(optional, new Answers([]))).toEqual({
      missing: 0,
      started: false,
    });
    expect(statusOf(optional, new Answers([answer('a', 'x')]))).toEqual({
      missing: 0,
      started: true,
    });
  });

  it('any option of a list starts the section', () => {
    const options = ['One', 'Two'].map((label, position) => ({
      id: label,
      questionId: 'list',
      position,
      label,
    }));
    const list = section([question('list', { type: 'CHOICES', options })]);
    expect(
      statusOf(list, new Answers([answer('list', 'true', 1)])).started,
    ).toBe(true);
  });

  it('without other contact to load if the guardian is the contact', () => {
    const people = section(
      [
        question('guardian', {
          required: true,
          group: 'LEGAL_GUARDIAN',
          field: 'GUARDIAN_NAME',
        }),
        question('same', { type: 'CHECKBOX', field: 'GUARDIAN_IS_CONTACT' }),
        question('contact', {
          required: true,
          group: 'EMERGENCY_CONTACT',
          field: 'CONTACT_NAME',
        }),
      ],
      { required: true },
    );
    expect(statusOf(people, new Answers([])).missing).toBe(2);
    expect(
      statusOf(people, new Answers([answer('same', 'true')])).missing,
    ).toBe(1);
  });

  it('another contact needs name and phone, not the address (criterion 17)', () => {
    const contact = { required: true, group: 'EMERGENCY_CONTACT' } as const;
    const contacts = section(
      [
        question('name', { ...contact, field: 'CONTACT_NAME' }),
        question('phone', { ...contact, field: 'CONTACT_PHONE' }),
        question('address', { ...contact, field: 'CONTACT_ADDRESS' }),
      ],
      { required: true },
    );
    const first = [
      answer('name', 'Marta'),
      answer('phone', '1155559876'),
      answer('address', 'Calle 1'),
    ];
    expect(
      statusOf(contacts, new Answers([...first, answer('name', 'Raúl', 1)])),
    ).toEqual({ missing: 1, started: true });
    expect(
      statusOf(
        contacts,
        new Answers([
          ...first,
          answer('name', 'Raúl', 1),
          answer('phone', '1155551111', 1),
        ]),
      ).missing,
    ).toBe(0);
  });
});

describe('summaryOf', () => {
  const sections = [
    section(
      [
        question('name', { required: true, field: 'FULL_NAME' }),
        question('judicial', { type: 'YES_NO', field: 'JUDICIAL' }),
      ],
      { required: true },
    ),
    section([question('court', { required: true })], {
      required: true,
      judicialOnly: true,
    }),
    section([question('notes')]),
  ];

  it('"Datos judiciales" counts only with a court case', () => {
    const name = answer('name', 'Lucía Paredes');
    expect(
      summaryOf(sections, new Answers([name, answer('judicial', 'false')])),
    ).toMatchObject({
      judicial: false,
      ready: true,
      missingValues: 0,
      searchKey: 'lucia paredes',
    });
    expect(
      summaryOf(sections, new Answers([name, answer('judicial', 'true')])),
    ).toMatchObject({
      judicial: true,
      ready: false,
      missingValues: 1,
    });
  });
});

describe('readValue', () => {
  const read = (extra: Partial<Question>, raw: string | null) =>
    readValue(question('q', extra), raw);

  it('stores the DNI with digits only', () => {
    expect(read({ field: 'NATIONAL_ID' }, ' 30.123.456 ')).toEqual({
      value: '30123456',
      problem: null,
    });
    expect(read({ field: 'NATIONAL_ID' }, '30a').problem).toBe('INVALID');
  });

  it('blank is fine, except the name', () => {
    expect(read({ required: true }, '  ')).toEqual({
      value: null,
      problem: null,
    });
    expect(read({ field: 'FULL_NAME' }, '').problem).toBe('REQUIRED');
    expect(read({ field: 'FULL_NAME' }, 'Lucía').problem).toBe('REQUIRED');
  });

  it('a list only takes its options', () => {
    const options = [{ id: 'o', questionId: 'q', position: 1, label: 'CABA' }];
    expect(read({ type: 'CHOICE', options }, 'CABA').problem).toBeNull();
    expect(read({ type: 'CHOICE', options }, 'Roma').problem).toBe('INVALID');
    expect(read({ type: 'CHECKBOX' }, 'true').problem).toBeNull();
    expect(read({ type: 'CHECKBOX' }, 'false').problem).toBe('INVALID');
  });

  it('checks dates, emails, phones and lengths', () => {
    expect(read({ type: 'DATE' }, '1992-03-01').problem).toBeNull();
    expect(read({ type: 'DATE' }, '1992-02-31').problem).toBe('INVALID');
    expect(read({ type: 'DATE' }, '2999-01-01').problem).toBe('FUTURE');
    expect(read({ field: 'EMAIL' }, 'lucia@').problem).toBe('INVALID');
    expect(read({ field: 'PHONE' }, '11 5555-1234').problem).toBeNull();
    expect(read({ field: 'PHONE' }, 'no tiene').problem).toBe('INVALID');
    expect(read({}, 'x'.repeat(201)).problem).toBe('TOO_LONG');
    expect(read({ type: 'LONG_TEXT' }, 'x'.repeat(5001)).problem).toBe(
      'TOO_LONG',
    );
  });
});
