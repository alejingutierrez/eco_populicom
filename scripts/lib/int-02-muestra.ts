/**
 * INT-02 (cierre) — muestra para revisión humana: lógica pura.
 *
 * Qué correos entran, cómo se parten en bloques, cómo se numeran sin revelar
 * agencia ni fecha, cómo se lee la hoja llena y cómo se compara con el juez
 * automático. Sin disco ni red: lo usan `scripts/int-02-muestra-revision.ts`,
 * `scripts/int-02-muestra-resultado.ts` y su prueba.
 */
import { listDraftUnits, stripTags, type Draft } from '@eco/shared';

export const DEFECT_TYPES = [
  'Dice que sube o baja contra los datos',
  'Cifra errada',
  'Atribuye a quien no lo dijo',
  'Fecha o día mal',
  'Exagera o dramatiza',
  'Dice que algo no pasó o fue lo único, sin respaldo',
  'Se contradice con otro bloque',
  'No se entiende',
  'Otro',
] as const;

export const SHEET_COLUMNS = ['Correo', 'Bloque', 'Texto enviado', '¿Tiene defecto? (sí / no)', 'Tipo de defecto', 'Comentario', 'ref'] as const;

export interface SampleCandidate {
  id: string;
  slug: string;
  /** `Diario` o `Semanal`. */
  kind: string;
  /** Día de Puerto Rico en que se envió. */
  day: string;
  sentAt: string;
}

/**
 * Los Diarios del rango y los Semanales del día indicado. Si una agencia
 * recibió dos veces el mismo tipo el mismo día (el Semanal de DDEC sale
 * duplicado por una regla manual), se toma el primero.
 */
export function selectSample<T extends SampleCandidate>(sends: T[], opts: { from: string; to: string; weeklyDay: string }): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const s of [...sends].sort((a, b) => a.sentAt.localeCompare(b.sentAt))) {
    const inRange = s.kind === 'Diario' ? s.day >= opts.from && s.day <= opts.to : s.kind === 'Semanal' && s.day === opts.weeklyDay;
    if (!inRange) continue;
    const key = `${s.slug}|${s.kind}|${s.day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Orden estable que no sigue ni la fecha ni la agencia; el número es la posición + 1. */
export function blindOrder<T extends { id: string }>(sends: T[]): T[] {
  return [...sends].sort((a, b) => fnv1a(a.id) - fnv1a(b.id) || a.id.localeCompare(b.id));
}

export interface ReviewBlock {
  /** `B1`, `B2`… dentro del correo (el código que usa el juez). */
  code: string;
  /** Clave del motor: `titular`, `párrafo`, `viñeta 1`, `insight negative 1`, `comparación 2`. */
  where: string;
  /** Nombre que ve quien revisa. */
  label: string;
  /** Texto enviado, sin HTML. */
  text: string;
  /** Texto enviado con sus negritas (para la página del correo). */
  html: string;
}

const SENTIMENT_ES: Record<string, string> = { negative: 'Lo negativo', neutral: 'Lo neutral', positive: 'Lo positivo' };

export function blockLabel(where: string): string {
  if (where === 'titular') return 'Titular';
  if (where === 'párrafo') return 'Párrafo';
  let m = where.match(/^viñeta (\d+)$/);
  if (m) return `Viñeta ${m[1]}`;
  m = where.match(/^insight (negative|neutral|positive) (\d+)$/);
  if (m) return `${SENTIMENT_ES[m[1]]} ${m[2]}`;
  m = where.match(/^comparación (\d+)$/);
  if (m) return `Comparación con la semana previa ${m[1]}`;
  return where.charAt(0).toUpperCase() + where.slice(1);
}

/** Un bloque por cada texto no vacío del correo enviado, en el orden en que se lee. */
export function blocksOf(final: Draft): ReviewBlock[] {
  return listDraftUnits(final)
    .filter((u) => stripTags(u.text ?? '').trim())
    .map((u, i) => ({ code: `B${i + 1}`, where: u.where, label: blockLabel(u.where), text: stripTags(u.text).replace(/\s+/g, ' ').trim(), html: u.text }));
}

/** Referencia de una fila de la hoja: correo + bloque. */
export const rowRef = (email: number, code: string) => `${String(email).padStart(2, '0')}-${code}`;

// ------------------------------------------------------------------ hoja llena

export interface FilledRow {
  ref: string;
  email: number;
  code: string;
  /** null = sin revisar. */
  defect: boolean | null;
  type: string | null;
  comment: string | null;
}

const YES = /^(s[ií]|s|x|yes|y|1|true)$/i;
const NO = /^(no|n|0|false)$/i;

/** Lee las filas de la hoja (por nombre de columna). Un tipo o comentario sin «sí / no» cuenta como defecto marcado. */
export function parseFilledRows(rows: Array<Record<string, unknown>>): FilledRow[] {
  const col = (r: Record<string, unknown>, start: string) => {
    const k = Object.keys(r).find((x) => x.trim().toLowerCase().startsWith(start));
    const v = k ? r[k] : null;
    return v === null || v === undefined ? '' : String(v).trim();
  };
  const out: FilledRow[] = [];
  for (const r of rows) {
    const ref = col(r, 'ref');
    const m = ref.match(/^(\d+)-(B\d+)$/);
    if (!m) continue;
    const ans = col(r, '¿tiene defecto');
    const type = col(r, 'tipo de defecto') || null;
    const comment = col(r, 'comentario') || null;
    const defect = YES.test(ans) ? true : NO.test(ans) ? false : type ? true : null;
    out.push({ ref, email: Number(m[1]), code: m[2], defect, type, comment });
  }
  return out;
}

export interface KeyEntry {
  email: number;
  id: string;
  slug: string;
  kind: string;
  day: string;
  blocks: Array<{ code: string; where: string; text: string }>;
}

export interface SampleSummary {
  blocks: number;
  reviewed: number;
  defects: number;
  /** Bloques con defecto / bloques revisados, en %. */
  ratePct: number | null;
  emails: number;
  emailsReviewed: number;
  emailsWithDefect: number;
  byType: Record<string, number>;
  byAgency: Record<string, { reviewed: number; defects: number }>;
  byKind: Record<string, { reviewed: number; defects: number }>;
  byBlock: Record<string, { reviewed: number; defects: number }>;
}

const pct1 = (a: number, b: number) => (b > 0 ? Math.round((1000 * a) / b) / 10 : null);
const bump = (o: Record<string, { reviewed: number; defects: number }>, k: string, defect: boolean) => {
  o[k] ??= { reviewed: 0, defects: 0 };
  o[k].reviewed += 1;
  if (defect) o[k].defects += 1;
};
/** `viñeta 2` → `viñeta`; `insight negative 1` → `insight`. */
const blockFamily = (where: string) => where.replace(/ (negative|neutral|positive)?\s*\d+$/, '').replace(/ (negative|neutral|positive)$/, '');

export function summarize(rows: FilledRow[], key: KeyEntry[]): SampleSummary {
  const byEmail = new Map(key.map((k) => [k.email, k]));
  const s: SampleSummary = {
    blocks: key.reduce((n, k) => n + k.blocks.length, 0), reviewed: 0, defects: 0, ratePct: null,
    emails: key.length, emailsReviewed: 0, emailsWithDefect: 0, byType: {}, byAgency: {}, byKind: {}, byBlock: {},
  };
  const reviewedEmails = new Set<number>();
  const badEmails = new Set<number>();
  for (const r of rows) {
    const k = byEmail.get(r.email);
    if (!k || r.defect === null) continue;
    s.reviewed += 1;
    reviewedEmails.add(r.email);
    if (r.defect) {
      s.defects += 1;
      badEmails.add(r.email);
      const t = r.type ?? 'Sin tipo';
      s.byType[t] = (s.byType[t] ?? 0) + 1;
    }
    bump(s.byAgency, k.slug, r.defect);
    bump(s.byKind, k.kind, r.defect);
    bump(s.byBlock, blockFamily(k.blocks.find((b) => b.code === r.code)?.where ?? '?'), r.defect);
  }
  s.ratePct = pct1(s.defects, s.reviewed);
  s.emailsReviewed = reviewedEmails.size;
  s.emailsWithDefect = badEmails.size;
  return s;
}

// ------------------------------------------------------------------ juez automático contra persona

export interface JudgeClaim { section: string; claim: string; verdict: string; why: string }
export interface JudgeVerdict { claims: JudgeClaim[]; contradictions_between_blocks?: string[] }

/** Bloques que el juez marcó (alguna afirmación que no es «verdadera»), por código. */
export function judgeDefectBlocks(v: JudgeVerdict, blocks: Array<{ code: string }>): { codes: Set<string>; unmapped: number } {
  const known = new Set(blocks.map((b) => b.code));
  const codes = new Set<string>();
  let unmapped = 0;
  // El juez a veces devuelve `claims` como texto (JSON cortado): no se itera letra a letra.
  for (const c of Array.isArray(v.claims) ? v.claims : []) {
    if (!c || typeof c !== 'object' || c.verdict === 'verdadera') continue;
    const code = (c.section ?? '').toUpperCase().match(/B\d+/)?.[0];
    if (code && known.has(code)) codes.add(code);
    else unmapped += 1;
  }
  return { codes, unmapped };
}

export interface Agreement {
  /** Bloques revisados por la persona y vistos por el juez. */
  compared: number;
  both: number;
  onlyHuman: number;
  onlyJudge: number;
  neither: number;
  /** De los defectos de la persona, % que el juez también marcó. */
  recallPct: number | null;
  /** De lo que marcó el juez, % que la persona también marcó. */
  precisionPct: number | null;
  agreementPct: number | null;
  judgeUnmapped: number;
}

export function compareWithJudge(rows: FilledRow[], key: KeyEntry[], judge: Map<number, JudgeVerdict>): Agreement {
  const a: Agreement = { compared: 0, both: 0, onlyHuman: 0, onlyJudge: 0, neither: 0, recallPct: null, precisionPct: null, agreementPct: null, judgeUnmapped: 0 };
  const byEmail = new Map(key.map((k) => [k.email, k]));
  const flagged = new Map<number, Set<string>>();
  for (const [email, v] of judge) {
    const k = byEmail.get(email);
    if (!k) continue;
    const r = judgeDefectBlocks(v, k.blocks);
    flagged.set(email, r.codes);
    a.judgeUnmapped += r.unmapped;
  }
  for (const r of rows) {
    const j = flagged.get(r.email);
    if (r.defect === null || !j) continue;
    a.compared += 1;
    const jd = j.has(r.code);
    if (r.defect && jd) a.both += 1;
    else if (r.defect) a.onlyHuman += 1;
    else if (jd) a.onlyJudge += 1;
    else a.neither += 1;
  }
  a.recallPct = pct1(a.both, a.both + a.onlyHuman);
  a.precisionPct = pct1(a.both, a.both + a.onlyJudge);
  a.agreementPct = pct1(a.both + a.neither, a.compared);
  return a;
}

/** Acuerdo entre dos personas sobre los bloques que ambas revisaron. */
export function compareReviewers(a: FilledRow[], b: FilledRow[]): { compared: number; agree: number; agreementPct: number | null; bothDefect: number; onlyA: number; onlyB: number } {
  const other = new Map(b.filter((r) => r.defect !== null).map((r) => [r.ref, r.defect as boolean]));
  const out = { compared: 0, agree: 0, agreementPct: null as number | null, bothDefect: 0, onlyA: 0, onlyB: 0 };
  for (const r of a) {
    if (r.defect === null || !other.has(r.ref)) continue;
    const d2 = other.get(r.ref)!;
    out.compared += 1;
    if (r.defect === d2) out.agree += 1;
    if (r.defect && d2) out.bothDefect += 1;
    else if (r.defect) out.onlyA += 1;
    else if (d2) out.onlyB += 1;
  }
  out.agreementPct = pct1(out.agree, out.compared);
  return out;
}
