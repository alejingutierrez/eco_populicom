/**
 * Validación del alta de un nombramiento (COR-08). Pura, para probarla sin DB.
 *
 * El alta dispara un correo al cliente, así que aquí se corta todo lo que
 * haría salir un correo raro: fechas imposibles o futuras, una cobertura que
 * empieza después del anuncio o demasiado atrás, y direcciones mal escritas.
 */

export interface AppointmentInput {
  personName?: unknown;
  position?: unknown;
  predecessor?: unknown;
  announcedOn?: unknown;
  coverageStart?: unknown;
  recipients?: unknown;
  notes?: unknown;
  photoUrl?: unknown;
}

export interface AppointmentValues {
  personName: string;
  position: string;
  predecessor: string | null;
  announcedOn: string;
  coverageStart: string;
  /** null = usuarios activos de la agencia, resueltos al enviar. */
  recipients: string[] | null;
  notes: string | null;
  photoUrl: string | null;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const TZ = 'America/Puerto_Rico';
/** La cobertura puede arrancar antes del anuncio, pero no más que esto. */
export const MAX_COVERAGE_LEAD_DAYS = 14;
/** Un anuncio más viejo que esto ya no es noticia: casi seguro es un error de fecha. */
export const MAX_ANNOUNCED_AGE_DAYS = 30;

const todayYmd = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

function validYmd(s: string): boolean {
  if (!YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const dayDiff = (a: string, b: string): number =>
  Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function validateAppointmentInput(
  input: AppointmentInput,
  now: Date = new Date(),
): { ok: true; value: AppointmentValues } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const personName = str(input.personName);
  const position = str(input.position);
  const predecessor = str(input.predecessor);
  const announcedOn = str(input.announcedOn);
  const coverageStart = str(input.coverageStart) || announcedOn;
  const notes = str(input.notes);
  const photoUrl = str(input.photoUrl);
  const today = todayYmd(now);

  if (personName.length < 3 || personName.length > 255) errors.push('Escribe el nombre de la persona (3 a 255 caracteres).');
  if (position.length < 3 || position.length > 255) errors.push('Escribe el cargo (3 a 255 caracteres).');
  if (predecessor.length > 255) errors.push('El nombre de a quién sustituye es demasiado largo.');
  if (notes.length > 2000) errors.push('Las notas no pueden pasar de 2,000 caracteres.');

  if (!validYmd(announcedOn)) {
    errors.push('La fecha del nombramiento no es válida.');
  } else {
    if (announcedOn > today) errors.push('La fecha del nombramiento no puede ser futura.');
    if (dayDiff(today, announcedOn) > MAX_ANNOUNCED_AGE_DAYS) {
      errors.push(`La fecha del nombramiento es de hace más de ${MAX_ANNOUNCED_AGE_DAYS} días.`);
    }
    if (!validYmd(coverageStart)) {
      errors.push('La fecha de inicio del resumen no es válida.');
    } else {
      if (coverageStart > announcedOn) errors.push('El resumen no puede empezar después del nombramiento.');
      if (dayDiff(announcedOn, coverageStart) > MAX_COVERAGE_LEAD_DAYS) {
        errors.push(`El resumen puede empezar como máximo ${MAX_COVERAGE_LEAD_DAYS} días antes del nombramiento.`);
      }
    }
  }

  let recipients: string[] | null = null;
  if (input.recipients != null) {
    if (!Array.isArray(input.recipients)) {
      errors.push('La lista de destinatarios no es válida.');
    } else {
      const list = [...new Set(input.recipients.map((r) => str(r).toLowerCase()).filter(Boolean))];
      const bad = list.filter((r) => !EMAIL_REGEX.test(r));
      if (bad.length) errors.push(`Direcciones mal escritas: ${bad.join(', ')}.`);
      if (list.length > 50) errors.push('Demasiados destinatarios (máximo 50).');
      recipients = list.length ? list : null;
    }
  }

  // La foto tiene que vivir en nuestro dominio: las de los medios caducan.
  if (photoUrl && !/^https:\/\/(www\.)?citizens?echo\.com\/appointments\/[\w.-]+\.(jpe?g|png|webp)$/i.test(photoUrl)) {
    errors.push('La foto debe ser una dirección de citizenecho.com/appointments/.');
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      personName, position,
      predecessor: predecessor || null,
      announcedOn, coverageStart,
      recipients,
      notes: notes || null,
      photoUrl: photoUrl || null,
    },
  };
}
