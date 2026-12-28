import { Answers, type Question, type Section } from './admission-form.js';
import { personalChanges } from './personal-changes.js';

const question = (id: string, extra: Partial<Question>): Question => ({
  id,
  sectionId: 's',
  position: 0,
  label: id,
  help: null,
  type: 'SHORT_TEXT',
  required: false,
  field: null,
  group: null,
  heading: null,
  options: [],
  ...extra,
});

const section = {
  questions: [
    question('dni', { label: 'DNI', field: 'NATIONAL_ID' }),
    question('birth', { label: 'Nacimiento', field: 'BIRTH_DATE' }),
    question('contact', {
      label: 'Teléfono',
      field: 'CONTACT_PHONE',
      group: 'EMERGENCY_CONTACT',
    }),
    question('reason', { label: 'Motivo de consulta' }),
  ],
} as Section;

const NONE = new Answers([]);

describe('personalChanges', () => {
  it('never keeps an answer that could be clinical', () => {
    const changes = [
      { questionId: 'reason', entry: 0, value: 'Ansiedad' },
      { questionId: 'unknown', entry: 0, value: 'x' },
    ];
    expect(personalChanges(section, NONE, changes)).toEqual([]);
  });

  it('writes before and after as the person reads them', () => {
    const answers = new Answers([
      { questionId: 'dni', entry: 0, value: '30123456' },
    ]);
    const changes = [
      { questionId: 'dni', entry: 0, value: '5123456' },
      { questionId: 'birth', entry: 0, value: '1990-02-03' },
    ];
    expect(personalChanges(section, answers, changes)).toEqual([
      { label: 'DNI', before: '30.123.456', after: '5.123.456' },
      { label: 'Nacimiento', before: null, after: '03/02/1990' },
    ]);
  });

  it('tells which contact it was', () => {
    const changes = [
      { questionId: 'contact', entry: 0, value: null },
      { questionId: 'contact', entry: 1, value: '11 4444-0000' },
    ];
    expect(personalChanges(section, NONE, changes)).toEqual([
      { label: 'Contacto de emergencia, teléfono', before: null, after: null },
      {
        label: 'Contacto de emergencia 2, teléfono',
        before: null,
        after: '11 4444-0000',
      },
    ]);
  });
});
