/**
 * INT-02 — veredicto de un correo ENVIADO contra los criterios del revisor:
 *
 *   1. ninguna afirmación de dirección contradice su cifra, ni queda una
 *      variación sin nivel o una frase de calma con el nivel sostenido;
 *   3. cada corrección queda archivada con el antes y el después;
 *   4. ninguna palabra vetada.
 *
 * Desde el motor 1.2.0 (cierre de INT-02) el titular enviado tampoco puede
 * afirmar una ausencia, un superlativo o una dirección sin respaldo en los
 * hechos. En los correos anteriores a esa versión se informa, pero no cuenta:
 * la regla no existía cuando se enviaron.
 *
 * Además cuenta los signos dobles («bajó -18 %»), que no son un criterio pero
 * sí un defecto de redacción. Puro: lo usan `scripts/int-02-enviados-check.ts`
 * y su prueba.
 */
import {
  findSignedDirections, findVetoed, formatLongDay, hardHeadlineDefects, headlineDefects, listDraftUnits, stripTags,
  type Draft, type Fact, type FactPackage,
} from '@eco/shared';

const LEVEL_TYPES = ['direccion_sin_nivel', 'mejora_con_nivel_sostenido'];

export interface SentRow {
  slug: string;
  templateKey: string;
  sentAt: string;
  final: Draft | null;
  warnings: Array<{ type: string; where?: string; quote?: string }>;
  residual: Array<{ type: string; where?: string; quote?: string }>;
  safetyNetLog: Array<{ action: string; where?: string; text?: string; after?: string }>;
  correctorRan: boolean;
  hasDraft1: boolean;
  hasDraft2: boolean;
  /** Errores de la composición (un corrector que falló no deja borrador y no es una corrección). */
  errors: string[];
  /** Para el chequeo del titular: hechos y ventana archivados, versión del motor y nombres de la agencia. */
  facts?: Record<string, Fact> | null;
  window?: { startYmd?: string; endYmd?: string; dayYmd?: string | null } | null;
  composerVersion?: string | null;
  agencyNames?: Array<string | null | undefined>;
}

/**
 * Paquete de hechos tal como lo vio el motor, rearmado desde el archivo: los
 * hechos son los guardados (no se recalculan) y la serie sale de sus ids.
 */
export function archivedFactPackage(facts: Record<string, Fact>, window: SentRow['window'], fallbackYmd: string): FactPackage {
  const seriesDates = Object.keys(facts).map((k) => k.match(/^series_(\d{4}-\d{2}-\d{2})$/)?.[1]).filter((d): d is string => !!d).sort();
  const endYmd = window?.endYmd ?? seriesDates.at(-1) ?? fallbackYmd;
  const startYmd = window?.startYmd ?? seriesDates[0] ?? endYmd;
  const dayYmd = window?.dayYmd ?? seriesDates.at(-1) ?? endYmd;
  return {
    facts, dayYmd, dayLabel: formatLongDay(dayYmd), startLabel: formatLongDay(startYmd), endLabel: formatLongDay(endYmd),
    windowDays: seriesDates.length || 7, seriesDates, minBase: 30, prevTotals: null, prevTotalsSource: 'none',
  };
}

/** «composer-1.2.0» o posterior: el chequeo del titular ya existía al componer. */
export function hasHeadlineRule(composerVersion: string | null | undefined): boolean {
  const m = (composerVersion ?? '').match(/^composer-(\d+)\.(\d+)\./);
  return !!m && (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 2));
}

export interface SentVerdict {
  vetoed: string[];
  contradictions: string[];
  doubleSigns: string[];
  levelWarnings: string[];
  residual: string[];
  /** Correcciones sin el antes o sin el después en el archivo. */
  unarchived: string[];
  /** Titular enviado con ausencia, superlativo o dirección sin respaldo. */
  headline: string[];
  /** false en correos anteriores al motor 1.2.0: `headline` se informa y no cuenta. */
  headlineCounts: boolean;
  ok: boolean;
}

export function judgeSent(row: SentRow): SentVerdict {
  const vetoed: string[] = [];
  const contradictions: string[] = [];
  const doubleSigns: string[] = [];
  for (const u of row.final ? listDraftUnits(row.final) : []) {
    const text = stripTags(u.text ?? '');
    for (const v of findVetoed(text)) vetoed.push(`${u.where}: «${v}»`);
    for (const s of findSignedDirections(text)) {
      (s.kind === 'contradice' ? contradictions : doubleSigns).push(`${u.where}: «${s.quote}»`);
    }
  }
  const levelWarnings = [...row.warnings, ...row.residual]
    .filter((w) => LEVEL_TYPES.includes(w.type))
    .map((w) => `${w.where ?? '?'}: ${w.type}`);
  const residual = row.residual.filter((w) => !LEVEL_TYPES.includes(w.type)).map((w) => `${w.where ?? '?'}: ${w.type} «${w.quote ?? ''}»`);

  const unarchived: string[] = [];
  if (!row.final) unarchived.push('sin texto final archivado');
  const correctorFailed = row.errors.some((e) => /^corrector:/.test(e));
  if (row.correctorRan && !correctorFailed && !(row.hasDraft1 && row.hasDraft2)) unarchived.push('corrector sin borrador antes o después');
  for (const e of row.safetyNetLog) {
    // Un párrafo que quedó vacío se reemplaza: su «antes» es legítimamente vacío.
    if (e.action === 'aviso' || e.action === 'parrafo_reemplazado') continue;
    if (e.action === 'nivel_añadido' ? !(e.text && e.after) : !(e.text ?? '').trim() && e.action !== 'titular_reemplazado') {
      unarchived.push(`${e.action} en ${e.where ?? '?'} sin texto`);
    }
  }
  const headline = row.final && row.facts
    ? hardHeadlineDefects(headlineDefects(row.final.headline ?? '', {
      pkg: archivedFactPackage(row.facts, row.window, row.sentAt.slice(0, 10)),
      scope: row.templateKey === 'daily-sentiment-summary' ? 'day' : 'period',
      agencyNames: row.agencyNames,
    })).map((d) => `${d.type.replace(/^titular_/, '')} «${d.quote}»`)
    : [];
  const headlineCounts = hasHeadlineRule(row.composerVersion);
  // El signo doble se informa pero no rompe ningún criterio.
  const ok = !vetoed.length && !contradictions.length && !levelWarnings.length && !residual.length && !unarchived.length
    && !(headlineCounts && headline.length);
  return { vetoed, contradictions, doubleSigns, levelWarnings, residual, unarchived, headline, headlineCounts, ok };
}
