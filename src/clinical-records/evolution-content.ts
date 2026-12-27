import { createHash } from 'node:crypto';
import type {
  EvolutionFormat,
  SessionModality,
} from '../generated/prisma/client.js';

/**
 * Sections of each template (HU-25, criterion 6). The titles are copied to
 * the evolution when it's written, so changing them here never touches what
 * is already signed. "Texto libre" is one section without a title.
 */
export const EVOLUTION_SECTIONS: Record<EvolutionFormat, readonly string[]> = {
  INTEGRATIVE: [
    'Objetivos de la sesión',
    'Intervención',
    'Episodios significativos',
    'Cierre, sugerencias e indicaciones',
  ],
  FREE_TEXT: [''],
};

export interface SignedEvolutionContent {
  id: string;
  clinicalRecordId: string;
  /** "YYYY-MM-DD". */
  sessionDate: string;
  modality: SessionModality;
  format: EvolutionFormat;
  /** In order, the empty ones too. */
  sections: { title: string; text: string }[];
}

/**
 * SHA-256 of what is signed (HU-26, criterion 6). To check a signature,
 * compute it again from the saved rows: any later change gives another hash.
 * The keys are listed one by one so their order never depends on the caller.
 * Changing this function makes every earlier signature look altered.
 */
export function evolutionHash(e: SignedEvolutionContent): string {
  return sha256({
    type: 'evolution',
    id: e.id,
    clinicalRecordId: e.clinicalRecordId,
    sessionDate: e.sessionDate,
    modality: e.modality,
    format: e.format,
    sections: e.sections.map((s) => ({ title: s.title, text: s.text })),
  });
}

/** Same, for a clarification note (HU-27, criterion 6). */
export function noteHash(n: {
  id: string;
  evolutionId: string;
  text: string;
}): string {
  return sha256({
    type: 'clarification_note',
    id: n.id,
    evolutionId: n.evolutionId,
    text: n.text,
  });
}

const sha256 = (content: object) =>
  createHash('sha256').update(JSON.stringify(content)).digest('hex');
