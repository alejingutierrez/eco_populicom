/**
 * Reglas por código de los correos «Primera plana» (dic 2026; motor 2.0.0).
 *
 * Los perfiles `daily` y `weekly` escriben, además del titular, el párrafo,
 * las viñetas y los insights, cinco bloques nuevos: bajada, contexto, atención
 * prioritaria, una línea por asunto abierto y qué pasó en los días pico. Y
 * cambian de regla: la prosa cuenta QUÉ PASÓ, QUIÉN LO DIJO y QUÉ SIGUE
 * ABIERTO; los conteos, los porcentajes y las variaciones viven en las
 * tarjetas, las tablas y la gráfica del correo.
 *
 * Aquí está lo que el código comprueba y hace cumplir sobre el borrador CON
 * MARCADORES, antes de rellenar:
 *
 *  - `cifra_en_prosa` (duro): un marcador `{{id}}` fuera de la comparación del
 *    semanal (que admite UNA cifra por ítem), o un conteo, un porcentaje, una
 *    comparación de volumen o una variación en la prosa (`prose-figures`).
 *  - `atencion_fuera_de_regla`: el bloque de atención solo puede salir de un
 *    punto pendiente que trajo el analista (`open_points`), empieza con un
 *    infinitivo y no evalúa ni apremia.
 *  - `bloque_fuera_de_forma`: un asunto sin «Tema: punto», o que habla de otro
 *    asunto de la lista; un día pico que no es de los días con más menciones;
 *    una viñeta sin su titular inicial (aviso).
 *  - `dominio_sin_respaldo` (aviso): «dominó la conversación», «las menciones
 *    giraron en torno a…». Va al corrector; la oración no se quita.
 *
 * Reglas de integridad que cumplen TODAS las etapas (aquí, en las redes de
 * nivel y de cuerpo, en la red de seguridad y en el verificador), a través de
 * `pruneSentences`:
 *
 *  - `issues` es POSICIONAL: el ítem i nombra el asunto abierto i. Nada lo
 *    borra ni lo mueve; el que no se sostiene queda en ''.
 *  - `attention` es todo o nada: si pierde una oración, queda en ''.
 *  - una viñeta conserva su titular inicial; sin cuerpo, sale entera.
 *
 * Funciones puras y deterministas: el re-relleno de una composición guardada
 * las aplica igual y obtiene el mismo texto.
 */
import { formatLongDay } from '../format-period';
import { issueNameOf, namesIssue } from './body-check';
import type { FactPackage } from './facts';
import { hardDefects, isComparisonUnit, listDraftUnits, mapDraft, stripTags, type DraftUnit, type LintContext } from './lint';
import { findConversationFraming, findCountFigures, findProseFigures } from './prose-figures';
import { pruneSentences, splitLead, splitSentences, type SafetyNetLogEntry } from './safety-net';
import { EDITORIAL_MAX_ISSUES, EDITORIAL_MAX_PEAKS } from './schemas';
import type { CodeDefect, Draft, Fact } from './types';

const MARKER_RE = /\{\{[a-zA-Z0-9_\-]+\}\}/g;
const fold = (s: string) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s: string) => stripTags(s ?? '').trim().split(/\s+/).filter(Boolean);

// ------------------------------------------------------------------ días pico

export interface PeakDay {
  ymd: string;
  /** «martes 1 de diciembre». */
  label: string;
  /** «Martes 1»: como abre su línea en el bloque `peaks`. */
  short: string;
  total: number;
}

/**
 * Los días con más menciones del periodo (hasta 3), en orden de fecha. Los
 * calcula el código con la misma serie que dibuja la gráfica del correo; el
 * redactor solo cuenta qué pasó en cada uno. Empates: gana el día anterior.
 */
export function peakDays(pkg: Pick<FactPackage, 'facts' | 'seriesDates'>, max = EDITORIAL_MAX_PEAKS): PeakDay[] {
  return pkg.seriesDates
    .map((ymd) => ({ ymd, total: pkg.facts[`series_${ymd}`]?.value ?? 0 }))
    .filter((d) => d.total > 0)
    .sort((a, b) => b.total - a.total || a.ymd.localeCompare(b.ymd))
    .slice(0, max)
    .sort((a, b) => a.ymd.localeCompare(b.ymd))
    .map((d) => {
      const label = formatLongDay(d.ymd);
      const [dow, day] = label.split(' ');
      return { ...d, label, short: `${dow.charAt(0).toUpperCase()}${dow.slice(1)} ${day}` };
    });
}

/** Bloque «DÍAS PICO» del prompt de los perfiles editoriales. Sin cifras: solo qué días son. */
export function peakDaysContext(pkg: Pick<FactPackage, 'facts' | 'seriesDates'>): string {
  const days = peakDays(pkg);
  if (!days.length) return '';
  return [
    'DÍAS PICO (los días con más menciones del periodo, calculados por código; van en orden de fecha):',
    ...days.map((d) => `- ${d.short} (${d.label})`),
    '- El bloque peaks lleva una línea por cada uno de estos días SOLO si las muestras escritas ese día muestran qué pasó; no digas en el texto que fue un día de más menciones.',
  ].join('\n');
}

// ------------------------------------------------------------------ asuntos (posicional)

/** Asunto abierto tal como lo vio el redactor: su nombre y, si la hay, su narrativa más activa. */
export interface EditorialIssue {
  name: string;
  /** Otros nombres con los que se puede reconocer (la narrativa más activa del asunto). */
  aliases?: string[];
}

/** Asuntos de `buildOpenIssues` en la forma que usan estas reglas (los 3 de la tabla, en su orden). */
export function editorialIssues(issues: { issues: Array<{ name: string; lead?: { name: string } | null }> } | null | undefined): EditorialIssue[] {
  return (issues?.issues ?? []).slice(0, EDITORIAL_MAX_ISSUES).map((i) => ({ name: i.name, aliases: i.lead?.name ? [i.lead.name] : [] }));
}

/**
 * Nombres de los asuntos abiertos con los que se compuso un texto, en el orden
 * de la tabla. Salen de las etiquetas de los hechos `issue_N_*` archivados:
 * sirven para alinear `issues` cuando el correo se envía más tarde y la tabla
 * de asuntos cambió de orden.
 */
export function composedIssueNames(facts: Record<string, Fact> | null | undefined): string[] {
  const out: string[] = [];
  for (let n = 1; n <= EDITORIAL_MAX_ISSUES; n++) {
    const name = facts ? issueNameOf(facts, String(n)) : null;
    if (!name) break;
    out.push(name);
  }
  return out;
}

/** Deja `issues` con un lugar por asunto abierto: rellena con '' o recorta. No reordena. */
export function fitIssueSlots(d: Draft, count: number): Draft {
  if (d.issues === undefined) return d;
  const n = Math.max(0, Math.min(EDITORIAL_MAX_ISSUES, count));
  const cur = d.issues ?? [];
  if (cur.length === n && cur.every((x) => typeof x === 'string')) return d;
  return { ...d, issues: Array.from({ length: n }, (_, i) => (typeof cur[i] === 'string' ? cur[i] : '')) };
}

/**
 * Texto de cada asunto de la tabla QUE SE ENVÍA (`current`, de
 * `buildOpenIssues` al momento del envío), tomado de las líneas que escribió
 * el motor (`lines`, en el orden de `composedNames`). Se alinea por el nombre
 * del asunto, no por la posición: entre la composición y el envío la tabla
 * puede cambiar de orden. Mismos índices que `current`; `null` donde no hay
 * texto (el correo usa el nombre del asunto).
 */
export function alignIssueTitles(
  lines: Array<string | null | undefined> | null | undefined,
  composedNames: string[],
  current: Array<{ name: string }> | null | undefined,
): Array<string | null> {
  const src = lines ?? [];
  return (current ?? []).map((issue) => {
    const k = composedNames.indexOf(issue.name);
    const text = k >= 0 ? stripTags(src[k] ?? '').trim() : '';
    return text || null;
  });
}

// ------------------------------------------------------------------ contexto del chequeo

export interface EditorialCheckContext {
  pkg: Pick<FactPackage, 'facts' | 'seriesDates'>;
  /** Porcentajes que constan en las muestras (los del hecho no se marcan). */
  lint: Pick<LintContext, 'samplePercents'>;
  /** Asuntos abiertos que vio el redactor, en el orden de la tabla. */
  issues: EditorialIssue[];
  /**
   * Puntos pendientes que trajo el analista (`findings.open_points[].what`);
   * lista vacía si no hubo analista o no encontró ninguno. La atención tiene
   * que corresponder a uno de ellos.
   */
  openPoints: string[];
}

// ------------------------------------------------------------------ cifras

/** Cifras que le quedan por usar a un ítem de la comparación del semanal. */
interface FigureBudget { left: number }

/**
 * Razones por las que una oración (o un titular de viñeta) no puede salir.
 *
 *  - Bloques normales: cualquier marcador y cualquier conteo o volumetría.
 *  - Comparación del semanal (`budget`): como máximo una cifra por ítem, sea
 *    un marcador o un conteo o porcentaje escrito a mano; la segunda se marca.
 */
function figureReasons(sentence: string, where: string, ctx: EditorialCheckContext, budget?: FigureBudget): CodeDefect[] {
  const plain = stripTags(sentence ?? '');
  const bad = (quote: string): CodeDefect => ({ where, type: 'cifra_en_prosa', quote, severity: 'hard' });
  const markers = plain.match(MARKER_RE) ?? [];
  // El marcador se cuenta aparte: «§» evita que «{{x}} menciones» se marque dos veces.
  const text = plain.replace(MARKER_RE, '§');
  if (budget) {
    // Una cifra suelta, sin oración que diga de qué es («…frente a la semana
    // previa. {{topic_up_1_rise_pct}}»): el redactor colgó el marcador al final
    // del ítem. Se quita ese resto y no gasta la cifra del ítem.
    if ((markers.length || /\d/.test(text)) && !/\p{L}/u.test(text)) return [bad(plain.trim())];
    const out: CodeDefect[] = [];
    for (const f of [...markers, ...findCountFigures(text, ctx.lint)]) {
      if (budget.left > 0) budget.left -= 1;
      else out.push(bad(f));
    }
    return out;
  }
  return [...markers.map(bad), ...findProseFigures(text, ctx.lint).map(bad)];
}

/** Titular inicial + oraciones del cuerpo, en el orden en que las recorre `pruneSentences`. */
function unitParts(u: Pick<DraftUnit, 'kind' | 'text'>): string[] {
  if (u.kind === 'headline') return [u.text];
  const lead = u.kind === 'item' ? splitLead(u.text) : null;
  return lead ? [lead.lead, ...splitSentences(lead.rest)] : splitSentences(u.text);
}

// ------------------------------------------------------------------ forma de los bloques

const ISSUE_LINE_RE = /^[^:]{2,60}:\s*\S/u;
/** «Martes 1: …» (se tolera «Martes 1 de diciembre: …»). */
const PEAK_LINE_RE = /^(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\s+(\d{1,2})(?:\s+de\s+\p{L}+)?\s*:\s*\S/iu;
/** «Tener», «Confirmar», «Precisar», «Prepararse»: un infinitivo al inicio. */
const INFINITIVE_START_RE = /^[«"“¿¡(]?\p{L}+(?:ar|er|ir|ír)(?:se|le|les|lo|la|los|las|nos)?(?![\p{L}])/u;
/** Lo que la atención no dice: que algo es grave o urgente. */
const ATTENTION_URGENCY_RE = /(?<![\p{L}])(graves?|gravedad|urgentes?|urgencia|urgen?|alarmantes?|preocupantes?|inmediatamente|de\s+inmediato|cuanto\s+antes|lo\s+antes\s+posible|sin\s+demora|a\s+la\s+brevedad)(?![\p{L}])/iu;

/** Una línea de asunto: tema de 2 a 5 palabras y punto de 4 a 10. Pasado el tope duro, se vacía. */
export const ISSUE_TOPIC_MAX = 5;
export const ISSUE_POINT_MAX = 10;
export const ISSUE_TOPIC_HARD_MAX = 7;
export const ISSUE_POINT_HARD_MAX = 14;
/** «la cobertura sigue activa», «con Noticentro como principal voz»: eso es la conversación, no el asunto. */
const ISSUE_COVERAGE_RE = /(?<![\p{L}])(cobertura|menciones|voz\s+principal|principal\s+voz|sigue\s+activ[oa]|generó\s+(?:reacciones|comentarios))(?![\p{L}])/iu;
/** Una línea de día pico cuenta un solo hecho (con su «Martes 1:»). */
export const PEAK_MAX_WORDS = 24;

/** Ni lo que la constitución llama conjetura: «ante posibles preguntas», «por si escala». */
const ATTENTION_CONJECTURE_RE = /(?<![\p{L}])(posibles?|probables?|posiblemente|probablemente|eventual(?:es|mente)?|previsibles?|previsiblemente|en\s+caso\s+de\s+que|por\s+si)(?![\p{L}])/iu;

export const ATTENTION_MAX_WORDS = 35;
/** Pasado este largo la atención ya no es una nota: se quita. */
export const ATTENTION_HARD_MAX_WORDS = 50;

/** «Recibimiento de Miss Universe: sin punto pendiente»: si no hay punto abierto, la línea va vacía. */
const ISSUE_NOTHING_OPEN_RE = /(?<![\p{L}])(sin\s+(?:ning[uú]n\s+)?(?:puntos?|asuntos?|temas?|nada)\s+(?:pendientes?|abiertos?)|sin\s+pendientes|nada\s+(?:pendiente|abierto|por\s+resolver)|no\s+(?:hay|queda|quedan|deja|dej[oó])\s+(?:nada|puntos?|asuntos?|temas?|pendientes)(?:\s+(?:pendientes?|abiertos?))?)(?![\p{L}])/iu;

/** Palabras que no identifican de qué habla una atención o un punto pendiente. */
const GENERIC_WORDS = new Set([
  'para', 'pero', 'como', 'cuando', 'donde', 'dónde', 'quien', 'quienes', 'cual', 'cuales', 'sobre', 'ante', 'entre', 'tras', 'desde', 'hasta', 'según', 'segun',
  'este', 'esta', 'estos', 'estas', 'esos', 'esas', 'ellos', 'ellas', 'tener', 'mano', 'confirmar', 'precisar', 'posicion', 'dato', 'datos',
  'senalamiento', 'senalo', 'senalado', 'senalada', 'pregunta', 'pregunto', 'plazo', 'decision', 'pendiente', 'pendientes', 'dijo', 'dijeron', 'pidio', 'pidieron',
  'puerto', 'rico', 'gobierno', 'gobernadora', 'gobernador', 'departamento', 'agencia', 'secretario', 'secretaria', 'administracion',
  'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo',
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  'usuario', 'usuarios', 'medio', 'medios', 'muestras', 'menciones', 'publicacion', 'podria', 'podrian', 'haber', 'sido', 'esta', 'estan',
]);
const contentTokens = (text: string): string[] => Array.from(new Set(
  fold(stripTags(text)).split(/[^a-z0-9ñ-]+/).filter((t) => t.length >= 4 && !GENERIC_WORDS.has(t)),
));
/** Misma palabra, o misma raíz de cinco letras («incumplir» / «incumple»). */
const sameWord = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));

/** Palabras con contenido que la atención comparte con el punto pendiente que más se le parece. */
export function sharedWithOpenPoint(attention: string, openPoints: string[]): number {
  const mine = contentTokens(attention);
  let best = 0;
  for (const p of openPoints) {
    const theirs = contentTokens(p);
    best = Math.max(best, mine.filter((w) => theirs.some((t) => sameWord(w, t))).length);
  }
  return best;
}
/** La atención tiene que compartir al menos estas palabras con un punto pendiente del analista. */
export const ATTENTION_MIN_SHARED_WORDS = 3;

const wantsLead = (where: string) => /^viñeta\s/.test(where) || isComparisonUnit(where);

/** ¿El `<strong>` inicial es de verdad un titular? (3 a 14 palabras y un texto que empieza oración después). */
function leadProblem(text: string): string | null {
  const lead = splitLead(text);
  if (!lead) return 'sin titular inicial entre <strong>';
  const title = words(lead.lead);
  if (title.length < 3) return 'el <strong> inicial no es un titular (menos de tres palabras)';
  const rest = stripTags(lead.rest).trim();
  if (!rest) return 'la viñeta es solo su titular';
  if (/^\p{Ll}/u.test(rest)) return 'el <strong> inicial es parte de la oración, no un titular';
  return null;
}

interface FormState { peaks: PeakDay[]; seenPeaks: Set<string> }

/** Defectos de forma de un bloque (los duros vacían el bloque entero). */
function formDefects(u: Pick<DraftUnit, 'where' | 'kind' | 'text'>, ctx: EditorialCheckContext, state: FormState): CodeDefect[] {
  const plain = stripTags(u.text ?? '').replace(/\s+/g, ' ').trim();
  if (!plain) return [];
  const d = (type: CodeDefect['type'], quote: string, severity: CodeDefect['severity']): CodeDefect => ({ where: u.where, type, quote, severity });

  if (u.where === 'atención') {
    const out: CodeDefect[] = [];
    if (!ctx.openPoints.length) out.push(d('atencion_fuera_de_regla', 'el analista no trajo ningún punto pendiente (open_points)', 'hard'));
    else if (sharedWithOpenPoint(plain, ctx.openPoints) < ATTENTION_MIN_SHARED_WORDS) out.push(d('atencion_fuera_de_regla', 'no corresponde a ningún punto pendiente del analista (open_points)', 'hard'));
    if (!INFINITIVE_START_RE.test(plain)) out.push(d('atencion_fuera_de_regla', `no empieza con un infinitivo: «${plain.split(' ').slice(0, 3).join(' ')}…»`, 'hard'));
    const urgency = plain.match(ATTENTION_URGENCY_RE);
    if (urgency) out.push(d('atencion_fuera_de_regla', `evalúa o apremia: «${urgency[0]}»`, 'hard'));
    const conjecture = plain.match(ATTENTION_CONJECTURE_RE);
    if (conjecture) out.push(d('atencion_fuera_de_regla', `supone o predice: «${conjecture[0]}»`, 'hard'));
    const n = words(plain).length;
    if (n > ATTENTION_MAX_WORDS) out.push(d('atencion_fuera_de_regla', `${n} palabras (máximo ${ATTENTION_MAX_WORDS})`, n > ATTENTION_HARD_MAX_WORDS ? 'hard' : 'soft'));
    return out;
  }

  const issue = u.where.match(/^asunto (\d+)$/);
  if (issue) {
    const i = Number(issue[1]) - 1;
    const mine = ctx.issues[i];
    if (!mine) return [d('bloque_fuera_de_forma', 'no hay un asunto abierto en ese lugar de la lista', 'hard')];
    if (!ISSUE_LINE_RE.test(plain)) return [d('bloque_fuera_de_forma', 'sin la forma «Tema: punto que sigue abierto»', 'hard')];
    const colon = plain.indexOf(':');
    const topic = words(plain.slice(0, colon)).length;
    const point = words(plain.slice(colon + 1)).length;
    const nothing = plain.match(ISSUE_NOTHING_OPEN_RE);
    if (nothing) return [d('bloque_fuera_de_forma', `dice que no hay punto abierto («${nothing[0]}»): la línea va vacía`, 'hard')];
    // La línea habla del asunto, no de cuánto se habló de él.
    const coverage = plain.match(ISSUE_COVERAGE_RE);
    if (coverage) return [d('bloque_fuera_de_forma', `describe la conversación («${coverage[0]}»), no un punto que sigue abierto`, 'hard')];
    if (topic > ISSUE_TOPIC_HARD_MAX || point > ISSUE_POINT_HARD_MAX) return [d('bloque_fuera_de_forma', `tema de ${topic} palabras y punto de ${point} (máximo ${ISSUE_TOPIC_MAX} y ${ISSUE_POINT_MAX})`, 'hard')];
    const out: CodeDefect[] = [];
    if (topic > ISSUE_TOPIC_MAX || point > ISSUE_POINT_MAX) out.push(d('bloque_fuera_de_forma', `tema de ${topic} palabras y punto de ${point} (máximo ${ISSUE_TOPIC_MAX} y ${ISSUE_POINT_MAX})`, 'soft'));
    const names = (x: EditorialIssue) => [x.name, ...(x.aliases ?? [])].some((n) => namesIssue(plain, n));
    if (names(mine)) return out;
    const other = ctx.issues.findIndex((x, k) => k !== i && names(x));
    return other >= 0
      ? [d('bloque_fuera_de_forma', `habla del asunto ${other + 1} («${ctx.issues[other].name}»), no del ${i + 1}`, 'hard')]
      : [...out, d('bloque_fuera_de_forma', `no se reconoce el asunto «${mine.name}»`, 'soft')];
  }

  if (/^día pico \d+$/.test(u.where)) {
    const m = plain.match(PEAK_LINE_RE);
    if (!m) return [d('bloque_fuera_de_forma', 'sin la forma «Martes 1: qué pasó ese día»', 'hard')];
    const key = `${fold(m[1])} ${Number(m[2])}`;
    if (!state.peaks.some((p) => fold(p.short) === key)) return [d('bloque_fuera_de_forma', `«${m[1]} ${m[2]}» no es uno de los días pico`, 'hard')];
    if (state.seenPeaks.has(key)) return [d('bloque_fuera_de_forma', `«${m[1]} ${m[2]}» está repetido`, 'hard')];
    state.seenPeaks.add(key);
    const n = words(plain).length;
    return n > PEAK_MAX_WORDS ? [d('bloque_fuera_de_forma', `${n} palabras (máximo ${PEAK_MAX_WORDS}: un solo hecho por día)`, 'soft')] : [];
  }

  if (u.kind === 'item' && wantsLead(u.where)) {
    const problem = leadProblem(u.text);
    return problem ? [d('bloque_fuera_de_forma', problem, 'soft')] : [];
  }
  return [];
}

// ------------------------------------------------------------------ detector

/**
 * Defectos editoriales del borrador CON MARCADORES. Los duros los quita
 * `enforceEditorial` si el corrector no los resuelve; los avisos van al
 * corrector y quedan en el archivo.
 */
export function editorialDefects(raw: Draft, ctx: EditorialCheckContext): CodeDefect[] {
  const out: CodeDefect[] = [];
  const state: FormState = { peaks: peakDays(ctx.pkg), seenPeaks: new Set() };
  for (const u of listDraftUnits(raw)) {
    if (!stripTags(u.text ?? '').trim()) continue;
    const form = formDefects(u, ctx, state);
    out.push(...form);
    // Un bloque que ya sale entero por su forma no necesita además la lista de sus cifras.
    if (hardDefects(form).length && u.kind !== 'headline') continue;
    const budget: FigureBudget | undefined = isComparisonUnit(u.where) ? { left: 1 } : undefined;
    for (const part of unitParts(u)) out.push(...figureReasons(part, u.where, ctx, budget));
    // «dominó la conversación», «las menciones giraron en torno a…»: aviso para el
    // corrector (el titular tiene el suyo en `headline-check`; la comparación habla de eso).
    if (u.kind !== 'headline' && !budget) {
      for (const q of findConversationFraming(u.text)) out.push({ where: u.where, type: 'dominio_sin_respaldo', quote: q, severity: 'soft' });
    }
  }
  const seen = new Set<string>();
  return out.filter((x) => {
    const k = `${x.where}|${x.type}|${x.quote}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ------------------------------------------------------------------ red

/** «<strong>Radio Isla</strong> informó…» → «Radio Isla informó…»: ese `<strong>` no es un titular. */
const unwrapLead = (text: string) => text.replace(/^(\s*)<strong>([\s\S]*?)<\/strong>/i, '$1$2');

/**
 * Lo que el corrector no resolvió lo resuelve el código, sobre el borrador CON
 * MARCADORES:
 *
 *  - quita la oración con una cifra en la prosa (la viñeta conserva su titular
 *    y el resto; el titular del correo queda vacío y la red de seguridad lo
 *    repone);
 *  - vacía la atención, el asunto o el día pico que no cumple su regla o su
 *    forma (el asunto, en su sitio);
 *  - le quita el `<strong>` al inicio de una viñeta cuando no es un titular;
 *  - ajusta `issues` a un lugar por asunto abierto.
 *
 * Tras esta función `editorialDefects` no devuelve ningún defecto duro.
 */
export function enforceEditorial(raw: Draft, ctx: EditorialCheckContext): { draft: Draft; log: SafetyNetLogEntry[] } {
  const log: SafetyNetLogEntry[] = [];
  const state: FormState = { peaks: peakDays(ctx.pkg), seenPeaks: new Set() };
  const draft = mapDraft(fitIssueSlots(raw, ctx.issues.length), (text, where, kind) => {
    if (!stripTags(text ?? '').trim()) return kind === 'atomic' || kind === 'slot' ? '' : text;

    const form = hardDefects(formDefects({ where, kind, text }, ctx, state));
    if (form.length && kind !== 'headline') {
      log.push({ action: 'item_removido', where, text, after: '', reasons: form });
      return '';
    }

    const budget: FigureBudget | undefined = isComparisonUnit(where) ? { left: 1 } : undefined;
    if (kind === 'headline') {
      const reasons = figureReasons(text, where, ctx, budget);
      if (!reasons.length) return text;
      log.push({ action: 'frase_removida', where, text, after: '', reasons });
      return '';
    }
    const r = pruneSentences(text, kind, (s) => figureReasons(s, where, ctx, budget), { editorial: true });
    if (r.emptied && r.removed.length && kind !== 'paragraph') {
      log.push({ action: 'item_removido', where, text, after: '', reasons: r.removed.flatMap((x) => x.reasons) });
    } else {
      for (const x of r.removed) log.push({ action: 'frase_removida', where, text: x.text, after: r.text, reasons: x.reasons });
    }
    let out = r.text;
    if (out && kind === 'item' && wantsLead(where) && splitLead(out) && leadProblem(out)) {
      const before = out;
      out = unwrapLead(out);
      log.push({ action: 'aviso', where, text: before, after: out, reasons: [{ where, type: 'bloque_fuera_de_forma', quote: leadProblem(before) ?? '', severity: 'soft' }] });
    }
    return out;
  });
  return { draft, log };
}

// ------------------------------------------------------------------ ayuda al corrector

/** Texto que explica al corrector qué hacer con cada defecto de este módulo. */
export const EDITORIAL_DEFECT_HELP = `
- defecto de código 'cifra_en_prosa': ese bloque escribe un marcador {{id}}, un conteo de menciones, un porcentaje, el volumen, la posición de un día («el día con más menciones») o una comparación o variación de volumen («más que», «subió», «bajó»). El correo ya muestra esas cifras en sus tarjetas, sus tablas y su gráfica. Quita la cifra y la comparación y cuenta el hecho: qué pasó y quién lo dijo. Si al quitarla la oración queda sin nada que contar, elimínala. No la cambies por otra forma de decir cuánto («muchas menciones», «pocas», «la mayoría»).
- defecto de código 'cifra_sin_fuente': ese número no aparece en el texto de las muestras ni es una fecha. Si es una cifra del hecho (medidas firmadas, un monto, personas en una protesta), escríbela exactamente como está en la muestra; si no está en ninguna muestra, quita la oración o cuéntala sin la cifra.
- defecto de código 'atencion_fuera_de_regla': el bloque attention solo puede (a) nombrar, con sus palabras, un señalamiento, una pregunta, un plazo o una decisión pendiente que esté en open_points (no otro que tú veas en las muestras), (b) empezar con un infinitivo («Tener a mano…», «Confirmar…», «Precisar…»), (c) decir qué dato o qué posición conviene tener a mano, sin evaluar a nadie, sin decir que algo es grave o urgente y sin predecir ni suponer («ante posibles preguntas», «por si»), y (d) caber en 35 palabras. Reescríbelo cumpliendo las cuatro o déjalo en cadena vacía. Si no corresponde a ningún punto de open_points, escríbelo de nuevo a partir de UNO de esos puntos (sin mezclarlo con el tema que tenía) o déjalo vacío. Si open_points está vacío, va en cadena vacía.
- defecto de código 'particular_nombrado': el texto nombra a un ciudadano particular (el autor de un comentario). Cambia su nombre o su usuario por «un usuario en Facebook», «una usuaria», «un artesano»: a los particulares no se les nombra. Los medios, las instituciones y las figuras públicas sí llevan su nombre.
- defecto de código 'bloque_fuera_de_forma': un bloque no tiene la forma que el correo espera. En issues, cada línea es «Tema: punto que sigue abierto» (tema de 2 a 5 palabras, punto de 4 a 10) y habla del asunto que está en ESE lugar de la lista de asuntos abiertos (usa en el tema al menos una palabra que permita reconocerlo); dice qué queda sin resolver, no cuánto se habló del asunto ni quién lo cubrió. Si el asunto no deja nada pendiente o no puedes cumplir la forma, deja una cadena vacía ("") en ese lugar, sin mover las demás; no escribas «sin punto pendiente». En peaks, cada línea es «Martes 1: qué pasó ese día», con un solo hecho en una oración corta, y el día es uno de los de la lista DÍAS PICO; si no, quítala. En highlights y comparison, cada ítem abre con su titular entre <strong>…</strong> (4 a 9 palabras, sujeto y verbo literal, sin punto final) y sigue con una oración completa.`;
