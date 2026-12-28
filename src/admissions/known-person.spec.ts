import type { QuestionField } from '../generated/prisma/client.js';
import { Answers, type Section } from './admission-form.js';
import { fillBlanks } from './known-person.js';

const question = (id: QuestionField, group: string | null = null) => ({
  id,
  field: id,
  group,
  type: id === 'GUARDIAN_IS_CONTACT' ? 'CHECKBOX' : 'SHORT_TEXT',
  options: [],
});
const sections = [
  {
    questions: [
      question('GUARDIAN_NAME', 'LEGAL_GUARDIAN'),
      question('GUARDIAN_IS_CONTACT'),
      question('CONTACT_NAME', 'EMERGENCY_CONTACT'),
    ],
  },
] as unknown as Section[];
const answer = (questionId: QuestionField, value: string) => ({
  questionId,
  entry: 0,
  value,
});
const data = (contact: string, guardian: string) => ({
  person: {},
  groups: {
    EMERGENCY_CONTACT: [{ CONTACT_NAME: contact }],
    LEGAL_GUARDIAN: [{ GUARDIAN_NAME: guardian }],
  },
});

describe('fillBlanks, with "Es también el contacto" ticked', () => {
  const ticked = new Answers([answer('GUARDIAN_IS_CONTACT', 'true')]);

  it('unticks it if EDIN knows of another contact', () => {
    expect(fillBlanks(sections, ticked, data('Raúl', 'Marta'))).toEqual([
      answer('CONTACT_NAME', 'Raúl'),
      answer('GUARDIAN_NAME', 'Marta'),
      { questionId: 'GUARDIAN_IS_CONTACT', entry: 0, value: null },
    ]);
  });

  it('keeps it if both are the same person', () => {
    const filled = fillBlanks(sections, ticked, data('Marta', 'Marta'));
    expect(filled.map((a) => a.questionId)).not.toContain(
      'GUARDIAN_IS_CONTACT',
    );
  });

  it('never touches a guardian they already wrote', () => {
    const answers = new Answers([
      answer('GUARDIAN_IS_CONTACT', 'true'),
      answer('GUARDIAN_NAME', 'Ana'),
    ]);
    expect(fillBlanks(sections, answers, data('Raúl', 'Marta'))).toEqual([]);
  });
});
