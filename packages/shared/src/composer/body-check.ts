/**
 * Chequeos por código del CUERPO del correo (INT-02, cierre; segunda vuelta).
 *
 * La muestra revisada del 24 al 30-nov-2026 (276 bloques, 12,3 % con defecto)
 * mostró tres fallos que se repiten y que el código puede ver sobre el
 * borrador CON MARCADORES:
 *
 *  - `asunto_sin_nombre`: un bloque cita las cifras de un asunto abierto
 *    (`{{issue_N_*}}`) sin nombrarlo. El lector se las atribuye al hecho que el
 *    bloque venía contando: «El Supremo anuló el contrato de LUMA… El asunto
 *    lleva 32 días abierto», cuando las cifras eran del asunto «Demanda gobierno
 *    a NFE gas natural» (Gobernadora, 28 al 30-nov).
 *  - `dominio_sin_respaldo`: «concentró la mayor parte de la negatividad», «el
 *    mayor volumen de menciones negativas», sin una cifra citada en el bloque
 *    que pase de la mitad (DDEC 26 y 27-nov, Gobernadora 24 y 26-nov).
 *  - `marcador_como_monto`: un conteo usado como dinero («deudas de más de
 *    {{issue_3_week}} mil dólares», DF 27-nov: el 22 era el número de menciones).
 *
 * Los tres son duros: van al corrector con su explicación y, si sobreviven, el
 * código quita la oración (`enforceBodyClaims`). Es determinista: el relleno
 * de una composición guardada lo aplica igual.
 */
import { listDraftUnits, mapDraft } from './lint';
import { pruneSentences, splitLead, splitSentences, type SafetyNetLogEntry } from './safety-net';
import type { CodeDefect, Draft, Fact } from './types';

const MARKER_RE = /\{\{([a-zA-Z0-9_\-]+)\}\}/g;
const stripHtml = (s: string) => (s ?? '').replace(/<[^>]+>/g, '');
const markerIds = (text: string) => Array.from(text.matchAll(MARKER_RE), (m) => m[1]);
const fold = (s: string) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export interface BodyCheckContext {
  facts: Record<string, Fact>;
  scope: 'day' | 'period';
  /**
   * Correos «Primera plana»: al quitar una oración se respeta el tipo de bloque
   * (una viñeta conserva su titular, la atención es todo o nada y un asunto
   * queda en '' en su sitio).
   */
  editorial?: boolean;
}

// ------------------------------------------------------------------ asunto sin nombre

/** Palabras del nombre de un asunto que no lo identifican. */
const NAME_STOP = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'por', 'con', 'contra', 'para', 'que', 'en', 'y', 'a', 'al', 'su', 'sus', 'un', 'una',
  'sobre', 'tras', 'ante', 'entre', 'puerto', 'rico', 'gobierno', 'caso', 'asunto', 'tema',
  // La agencia y sus cargos aparecen en casi cualquier bloque: no distinguen un asunto de otro.
  'gobernadora', 'gobernador', 'departamento', 'agencia', 'secretario', 'secretaria', 'ddec', 'fortaleza',
]);

/** Palabras que identifican al asunto («Demanda gobierno a NFE gas natural» → demanda, nfe, gas, natural). */
export function issueNameTokens(name: string): string[] {
  return Array.from(new Set(fold(name).split(/[^a-z0-9ñ]+/).filter((t) => t.length >= 3 && !NAME_STOP.has(t))));
}

/** Misma palabra, o misma raíz de cinco letras («archiva» / «archivo», «demandó» / «demanda»). */
const sameWord = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));

/**
 * ¿El texto nombra el asunto? Basta una de sus palabras: el redactor parafrasea
 * («el anuncio de AbbVie», «la protesta del viernes») y eso está bien. Lo que se
 * marca es el bloque que no comparte NINGUNA: está hablando de otra cosa.
 */
export function namesIssue(text: string, name: string): boolean {
  const want = issueNameTokens(name);
  if (!want.length) return true;
  const have = fold(text).split(/[^a-z0-9ñ]+/).filter(Boolean);
  return want.some((w) => have.some((h) => sameWord(w, h)));
}

/** Nombre del asunto N, leído de la etiqueta de sus hechos (`…el asunto «nombre»…`). */
export function issueNameOf(facts: Record<string, Fact>, n: string): string | null {
  const label = facts[`issue_${n}_days_open`]?.label ?? facts[`issue_${n}_week`]?.label ?? '';
  return label.match(/asunto «([^»]+)»/)?.[1] ?? null;
}

const issueNumbers = (text: string) => Array.from(new Set(markerIds(text).map((id) => id.match(/^issue_(\d+)_/)?.[1]).filter((x): x is string => !!x)));

/**
 * Asuntos cuyas cifras cita una oración sin nombrarlos. La oración cumple si
 * nombra el asunto ella misma o ya lo nombró una oración anterior del bloque
 * («El asunto de NFE lleva 30 días abierto. Acumula 72 menciones.»). Que el
 * asunto aparezca DESPUÉS no basta: «El fallo sobre LUMA fue lo más visto:
 * Telemundo concentró {{issue_1_voice_share}}. Por separado, el asunto de NFE…»
 * le pega al fallo la cifra del asunto (Gobernadora, 1-dic-2026).
 */
function unnamedIssuesBySentence(text: string, facts: Record<string, Fact>): Array<{ index: number; n: string }> {
  const sentences = splitSentences(text).map((s) => stripHtml(s));
  const out: Array<{ index: number; n: string }> = [];
  sentences.forEach((s, i) => {
    for (const n of issueNumbers(s)) {
      const name = issueNameOf(facts, n);
      if (!name) continue;
      const here = namesIssue(s.replace(MARKER_RE, ' '), name);
      const before = sentences.slice(0, i).some((p) => namesIssue(p.replace(MARKER_RE, ' '), name));
      if (!here && !before) out.push({ index: i, n });
    }
  });
  return out;
}

// ------------------------------------------------------------------ dominio sin respaldo

/** «la mayor parte de la negatividad», «el mayor volumen de menciones negativas», «la mayoría de las críticas». */
export const BODY_DOMINANCE_RE = /(?<![\p{L}])(la mayor parte|la mayor[ií]a|el grueso|el mayor volumen)\s+de\s+(?:la\s+|las\s+|los\s+)?(?:menciones\s+|comentarios\s+|publicaciones\s+)?(negatividad|negativ[oa]s|positiv[oa]s|cr[ií]ticas?)(?![\p{L}])/iu;

const DAY_SCOPE_RE = /\b(del d[ií]a|de ayer|de hoy|del (?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo))\b/iu;

/**
 * ¿Alguna cifra citada en el bloque pasa de la mitad de las negativas?
 * Sirven: las negativas de un tópico, las de un asunto (sus menciones por su
 * % de negativas) y las de un día de la serie. Para las positivas no hay
 * desglose por tema: no se puede respaldar.
 */
function dominanceBacked(unit: string, sentence: string, polarity: 'neg' | 'pos', ctx: BodyCheckContext): boolean {
  if (polarity === 'pos') return false;
  const f = ctx.facts;
  const ofDay = DAY_SCOPE_RE.test(sentence.slice(sentence.search(BODY_DOMINANCE_RE)));
  const ref = (ofDay ? f.day_neg : f.week_neg)?.value;
  if (ref === undefined || ref <= 0) return false;
  const parts: number[] = [];
  for (const id of markerIds(unit)) {
    if (/^topic_\d+_neg$/.test(id) || /^series_.*_neg$/.test(id)) { if (f[id]) parts.push(f[id].value); continue; }
    const n = id.match(/^issue_(\d+)_/)?.[1];
    if (n && f[`issue_${n}_week`] && f[`issue_${n}_neg_pct`]) parts.push(Math.round((f[`issue_${n}_week`].value * f[`issue_${n}_neg_pct`].value) / 100));
  }
  return parts.some((p) => p * 2 > ref);
}

// ------------------------------------------------------------------ marcador como monto

/** Un marcador (todos son conteos, días o porcentajes) usado como dinero o seguido de «mil» / «millones». */
export const MARKER_AS_MONEY_RE = /\$\s*\{\{[a-zA-Z0-9_\-]+\}\}|\{\{[a-zA-Z0-9_\-]+\}\}\s*(?:mil(?:es)?|mill[oó]n(?:es)?)(?![\p{L}])|\{\{[a-zA-Z0-9_\-]+\}\}\s*(?:de\s+)?(?:d[oó]lares|pesos|USD)(?![\p{L}])/iu;

// ------------------------------------------------------------------ detector y red

function sentenceDefects(sentence: string, unit: string, where: string, ctx: BodyCheckContext): CodeDefect[] {
  const out: CodeDefect[] = [];
  const plain = stripHtml(sentence);
  const money = plain.match(MARKER_AS_MONEY_RE);
  if (money) out.push({ where, type: 'marcador_como_monto', quote: money[0], severity: 'hard' });
  const dom = plain.replace(MARKER_RE, ' ').replace(/«[^»]*»/g, ' ').match(BODY_DOMINANCE_RE);
  if (dom) {
    const polarity = /^positiv/i.test(dom[2]) ? 'pos' : 'neg';
    if (!dominanceBacked(stripHtml(unit), plain, polarity, ctx)) out.push({ where, type: 'dominio_sin_respaldo', quote: dom[0], severity: 'hard' });
  }
  return out;
}

/**
 * Defectos del cuerpo sobre el borrador CON MARCADORES. El titular no entra:
 * no lleva cifras y tiene su propio chequeo (`headline-check`).
 */
export function bodyClaimDefects(raw: Draft, ctx: BodyCheckContext): CodeDefect[] {
  const out: CodeDefect[] = [];
  for (const u of listDraftUnits(raw)) {
    if (u.kind === 'headline' || !stripHtml(u.text).trim()) continue;
    for (const n of new Set(unnamedIssuesBySentence(u.text, ctx.facts).map((x) => x.n))) {
      out.push({ where: u.where, type: 'asunto_sin_nombre', quote: `«${issueNameOf(ctx.facts, n)}»`, severity: 'hard' });
    }
    for (const s of splitSentences(u.text)) out.push(...sentenceDefects(s, u.text, u.where, ctx));
  }
  return out;
}

/** Texto que explica al corrector qué hacer con cada defecto de este módulo. */
export const BODY_DEFECT_HELP = `
- defecto de código 'asunto_sin_nombre': ese bloque usa las cifras de un asunto abierto (marcadores {{issue_N_*}}) sin nombrarlo, y el lector se las atribuye al hecho que el bloque venía contando. La cita del defecto trae el nombre del asunto. Di de qué asunto son esas cifras con las palabras de su nombre («el asunto de…») y sepáralas del otro hecho («por separado»), o quita esas cifras del bloque. No le pongas las cifras de un asunto a un hecho que no es ese asunto.
- defecto de código 'dominio_sin_respaldo': el bloque dice que algo concentró «la mayor parte», «la mayoría» o «el mayor volumen» de la negatividad, de las críticas o de las positivas, y ninguna cifra del bloque pasa de la mitad. Quita ese cuantificador: di cuántas menciones negativas tuvo el tema con su marcador, o di solo que fue uno de los temas con críticas.
- defecto de código 'marcador_como_monto': un marcador es un conteo de menciones, días o un porcentaje, nunca dinero. Escribe el monto tal como aparece en las muestras, sin marcador, o quita la cifra.`;

/**
 * Lo que el corrector no resolvió lo resuelve el código: se quita la oración
 * que cita el asunto sin nombrarlo, la que afirma el dominio sin respaldo y la
 * que usa un marcador como monto. Un ítem que queda vacío lo retira la red de
 * seguridad; un párrafo vacío lo reemplaza por el determinista.
 */
export function enforceBodyClaims(raw: Draft, ctx: BodyCheckContext): { draft: Draft; log: SafetyNetLogEntry[] } {
  if (!bodyClaimDefects(raw, ctx).length) return { draft: raw, log: [] };
  const log: SafetyNetLogEntry[] = [];
  const draft = mapDraft(raw, (text, where, kind) => {
    if (kind === 'headline' || !stripHtml(text).trim()) return text;
    if (ctx.editorial) {
      // El titular de la viñeta cuenta como una oración anterior: si nombra el
      // asunto, las cifras de la oración que sigue ya tienen dueño.
      const lead = kind === 'item' ? splitLead(text) : null;
      const leadText = lead ? stripHtml(lead.lead).trim() : '';
      const unnamedOf = (body: string) => (leadText
        ? unnamedIssuesBySentence(`${leadText}. ${body}`, ctx.facts).map((x) => ({ ...x, index: x.index - 1 }))
        : unnamedIssuesBySentence(body, ctx.facts));
      const r = pruneSentences(text, kind, (s, i, body) => {
        const reasons = sentenceDefects(s, text, where, ctx);
        if (i >= 0) {
          for (const x of unnamedOf(body).filter((u) => u.index === i)) reasons.push({ where, type: 'asunto_sin_nombre', quote: `«${issueNameOf(ctx.facts, x.n)}»`, severity: 'hard' });
        }
        return reasons;
      }, { editorial: true });
      for (const x of r.removed) log.push({ action: 'frase_removida', where, text: x.text, reasons: x.reasons });
      return r.text;
    }
    const unnamed = unnamedIssuesBySentence(text, ctx.facts);
    const kept: string[] = [];
    for (const [i, s] of splitSentences(text).entries()) {
      const reasons = sentenceDefects(s, text, where, ctx);
      const mine = unnamed.filter((x) => x.index === i).map((x) => x.n);
      for (const n of mine) reasons.push({ where, type: 'asunto_sin_nombre', quote: `«${issueNameOf(ctx.facts, n)}»`, severity: 'hard' });
      if (reasons.length) log.push({ action: 'frase_removida', where, text: s, reasons });
      else kept.push(s);
    }
    return kept.join(' ');
  });
  return { draft, log };
}
