/**
 * Verificación por código (spec 10.4, etapa 3a): marcadores `{{id}}`,
 * vetados (Anexo C), números sin fuente y largo del titular. Port de `fill`,
 * `fill_draft`, `code_lint` y `lint_draft` del prototipo (agents.py).
 */
import type { FactPackage } from './facts';
import { findProseFigures, numberWordsAsDigits, percentTokens } from './prose-figures';
import type { AnnotatedSampleSet, CodeDefect, Draft, Fact } from './types';
import { allSamples } from './samples';
import { findVetoed } from './vetoed';

export const HEADLINE_MAX_WORDS = 16;
export const HEADLINE_MAX_CHARS = 100;

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MARKER_RE = /\{\{([a-zA-Z0-9_\-]+)\}\}/g;
const DATE_RE = new RegExp(`(?<!\\d)\\d{1,2} de (${MONTHS.join('|')})(?![\\p{L}])`, 'giu');
const YEAR_RE = /(?<!\d)20\d\d(?!\d)/g;
const NUMBER_RE = /\d[\d.,]*/g;
/** «8:30», «10:00»: una hora. */
const TIME_RE = /(?<!\d)\d{1,2}:\d{2}(?!\d)/g;

// ------------------------------------------------------------------ recorrido del borrador

/**
 * Tipo de bloque, que dice qué se puede hacer con él cuando una etapa le quita
 * una oración:
 *  - `headline`: el titular (tiene su propio reemplazo).
 *  - `paragraph`: se quita la oración y el resto queda (párrafo, bajada, contexto).
 *  - `item`: ítem de una lista; si queda vacío, sale de la lista.
 *  - `atomic`: todo o nada (la atención y cada día pico, que es una sola línea
 *    «Día N: hecho»): si pierde una oración, queda en ''.
 *  - `slot`: ítem POSICIONAL (asuntos): si no se sostiene queda en '' en su sitio;
 *    nunca sale de la lista ni cambia de lugar.
 */
export type DraftUnitKind = 'headline' | 'paragraph' | 'item' | 'atomic' | 'slot';

export interface DraftUnit {
  where: string;
  kind: DraftUnitKind;
  text: string;
}

/** ¿El borrador trae los bloques editoriales? (los pone `normalizeDraft` en los perfiles de correo). */
export function isEditorialDraft(d: Draft | null | undefined): boolean {
  return !!d && typeof d.deck === 'string';
}

/**
 * Aplica `fn` a cada texto del borrador; devuelve un borrador nuevo con la
 * misma forma. Recorre los bloques en el orden en que se lee el correo; los
 * editoriales (bajada, contexto, atención, asuntos, días pico) solo si el
 * borrador los trae, así que un borrador de la web se recorre como siempre.
 */
export function mapDraft(d: Draft, fn: (text: string, where: string, kind: DraftUnitKind) => string): Draft {
  const out = { headline: fn(d.headline ?? '', 'titular', 'headline') } as Draft;
  if (d.deck !== undefined) out.deck = fn(d.deck ?? '', 'bajada', 'paragraph');
  out.paragraph = fn(d.paragraph ?? '', 'párrafo', 'paragraph');
  if (d.context !== undefined) out.context = fn(d.context ?? '', 'contexto', 'paragraph');
  out.highlights = (d.highlights ?? []).map((x, i) => fn(x, `viñeta ${i + 1}`, 'item'));
  if (d.insights) {
    out.insights = {
      negative: (d.insights.negative ?? []).map((x, i) => fn(x, `insight negative ${i + 1}`, 'item')),
      neutral: (d.insights.neutral ?? []).map((x, i) => fn(x, `insight neutral ${i + 1}`, 'item')),
      positive: (d.insights.positive ?? []).map((x, i) => fn(x, `insight positive ${i + 1}`, 'item')),
    };
  }
  if (d.comparison) out.comparison = d.comparison.map((x, i) => fn(x, `comparación ${i + 1}`, 'item'));
  if (d.sections) {
    out.sections = Object.fromEntries(
      Object.entries(d.sections).map(([k, s]) => [
        k,
        {
          narrative: fn(s.narrative ?? '', `sección ${k} narrativa`, 'paragraph'),
          points: (s.points ?? []).map((x, i) => fn(x, `sección ${k} punto ${i + 1}`, 'item')),
        },
      ]),
    );
  }
  if (d.attention !== undefined) out.attention = fn(d.attention ?? '', 'atención', 'atomic');
  if (d.issues !== undefined) out.issues = (d.issues ?? []).map((x, i) => fn(x ?? '', `asunto ${i + 1}`, 'slot'));
  if (d.peaks !== undefined) out.peaks = (d.peaks ?? []).map((x, i) => fn(x, `día pico ${i + 1}`, 'atomic'));
  return out;
}

export function listDraftUnits(d: Draft): DraftUnit[] {
  const units: DraftUnit[] = [];
  mapDraft(d, (text, where, kind) => { units.push({ where, kind, text }); return text; });
  return units;
}

/** ¿El bloque es un ítem de la comparación del semanal? (el único que puede llevar un marcador en un correo editorial). */
export const isComparisonUnit = (where: string) => /^comparación(?:\s|$)/.test(where);

/** Texto plano del borrador para QA, juez y archivo (port de `draft_text`). */
export function draftText(d: Draft): string {
  const blank = (x: string | undefined) => (x && x.trim() ? x : '(vacío)');
  const lines = [`TITULAR: ${d.headline}`];
  if (d.deck !== undefined) lines.push('', `BAJADA: ${blank(d.deck)}`);
  lines.push('', `PÁRRAFO: ${d.paragraph}`);
  if (d.context !== undefined) lines.push('', `CONTEXTO: ${blank(d.context)}`);
  lines.push('', 'VIÑETAS:', ...d.highlights.map((x) => `- ${x}`));
  if (d.insights) {
    lines.push('', 'INSIGHTS:');
    for (const k of ['negative', 'neutral', 'positive'] as const) for (const x of d.insights[k]) lines.push(`[${k}] ${x}`);
  }
  if (d.comparison) lines.push('', 'COMPARACIÓN CON EL PERIODO PREVIO:', ...d.comparison.map((x) => `- ${x}`));
  if (d.sections) {
    for (const [k, s] of Object.entries(d.sections)) {
      lines.push('', `SECCIÓN ${k.toUpperCase()}: ${s.narrative}`, ...s.points.map((x) => `- ${x}`));
    }
  }
  if (d.attention !== undefined) lines.push('', `ATENCIÓN (atención prioritaria sugerida): ${blank(d.attention)}`);
  if (d.issues !== undefined) lines.push('', 'ASUNTOS (una línea por asunto abierto, en el orden de la lista):', ...(d.issues.length ? d.issues.map((x, i) => `${i + 1}. ${blank(x)}`) : ['(ninguno)']));
  if (d.peaks !== undefined) lines.push('', 'DÍAS PICO:', ...(d.peaks.length ? d.peaks.map((x) => `- ${x}`) : ['(ninguno)']));
  return lines.join('\n');
}

// ------------------------------------------------------------------ marcadores

// Palabras que ya dicen hacia dónde fue una variación. Con una de ellas al lado,
// el signo de la cifra sobra («bajó -18 %», «+56 % más»): INT-02.
const UP_WORDS = 'sub(?:e|en|ió|ieron|ida)|aument(?:a|an|ó|aron|o)|alza|incremento|crecimiento|creci(?:ó|eron)|crecen?|más|mayor';
const DOWN_WORDS = 'baj(?:a|an|ó|aron)|ca(?:e|en|yó|yeron|ída)|descenso|reducción|disminución|disminu(?:ye|yen|yó|yeron)|se redu(?:ce|cen|jo|jeron)|descend(?:ió|ieron)|menos|menor';
const wordRe = (alt: string, flags = 'iu') => new RegExp(`(?<![\\p{L}])(?:${alt})(?![\\p{L}])`, flags);
const UP_RE = /* @__PURE__ */ wordRe(UP_WORDS);
const DOWN_RE = /* @__PURE__ */ wordRe(DOWN_WORDS);
/** «más»/«menos» justo después de la cifra: «{{x}} menos que el viernes», «{{x}} menciones menos». */
const AFTER_RE = /^\s*(?:%\s*)?(?:de\s+)?(?:\p{L}+\s+)?(más|mayor|menos|menor)(?![\p{L}])/iu;
/** Hasta 5 palabras antes del marcador, sin cruzar un punto, punto y coma o dos puntos. */
const BEFORE_WINDOW_RE = /(?:[^\s.;:!?]+\s+){0,5}[^\s.;:!?]*$/u;

/** Una variación con signo en lo que se muestra: `day_delta_pct` = «-76 %». */
const isSignedVariation = (id: string, f: Fact) => /_delta(_|$)/.test(id) && /^[+\-−]/.test(f.display) && f.value !== 0;

/**
 * Sentido que el texto ya le da a la cifra de este marcador: la palabra de
 * dirección más cercana antes de él («bajó», «un aumento de») o «más»/«menos»
 * justo después. `null` si el texto no dice nada («32 menciones ({{day_delta_pct}})»).
 * «bajó de {{a}} a {{b}}» es un recorrido entre dos niveles, no una variación.
 */
export function statedDirection(before: string, after: string): 'up' | 'down' | null {
  const aft = after.match(AFTER_RE)?.[1]?.toLowerCase();
  if (aft) return aft === 'más' || aft === 'mayor' ? 'up' : 'down';
  if (/^\s*(?:%\s*)?a\s+(?:\{\{|[+\-−]?\d)/u.test(after)) return null;
  // Un marcador previo cuenta como una palabra: «bajó a {{day_total}} menciones, un {{day_delta_pct}}».
  const win = before.replace(/\{\{[^{}]*\}\}/g, 'N').match(BEFORE_WINDOW_RE)?.[0] ?? '';
  let last: { dir: 'up' | 'down'; at: number } | null = null;
  for (const [dir, re] of [['up', UP_RE], ['down', DOWN_RE]] as const) {
    for (const m of win.matchAll(new RegExp(re.source, 'giu'))) {
      // «más» y «menos» antes de la cifra no son verbo («el día con menos menciones, {{x}}»).
      if (/^(más|mayor|menos|menor)$/i.test(m[0])) continue;
      if (!last || m.index! > last.at) last = { dir, at: m.index! };
    }
  }
  return last?.dir ?? null;
}

/**
 * Reemplaza `{{id}}` por el valor mostrado del hecho; un id inexistente se
 * quita y se reporta.
 *
 * Una variación con signo se escribe SIN signo cuando el texto ya dice el
 * sentido y coincide («bajó {{day_delta_pct}}» → «bajó 18 %»). Si el texto dice
 * lo contrario de la cifra («subió» con −18 %), se deja el signo y se reporta
 * `direccion_contradice_cifra`. Un «%» repetido tras el marcador se quita.
 */
export function fillPlaceholders(
  text: string,
  facts: Record<string, Fact>,
  where = 'texto',
  problems: CodeDefect[] = [],
  keepInvalid = false,
): string {
  const src = text ?? '';
  const out = src.replace(MARKER_RE, (m, id: string, offset: number) => {
    const f = facts[id];
    if (!f) {
      problems.push({ where, type: 'marcador_invalido', quote: m, severity: 'hard' });
      // Para la red de seguridad se deja el marcador: el lint lo ve y quita la frase entera.
      return keepInvalid ? m : '';
    }
    if (!isSignedVariation(id, f)) return f.display;
    const said = statedDirection(stripTags(src.slice(0, offset)), stripTags(src.slice(offset + m.length)));
    if (!said) return f.display;
    if ((said === 'up') === (f.value > 0)) return f.display.replace(/^[+\-−]\s*/, '');
    problems.push({ where, type: 'direccion_contradice_cifra', quote: m, severity: 'hard' });
    return f.display;
  });
  // «{{week_neg_pct}} %»: el valor mostrado ya trae su «%».
  return out.replace(/%(?:\s*%)+/g, '%');
}

export function fillDraft(d: Draft, facts: Record<string, Fact>, opts: { keepInvalid?: boolean } = {}): { filled: Draft; problems: CodeDefect[] } {
  const problems: CodeDefect[] = [];
  const filled = mapDraft(d, (t, where) => fillPlaceholders(t, facts, where, problems, !!opts.keepInvalid));
  return { filled, problems };
}

// ------------------------------------------------------------------ lint

export interface LintContext {
  /** Números permitidos como texto (valores de hechos, días del mes, la ventana). */
  allowedNumbers: Set<string>;
  /** Nombres propios con dígitos que no son cifras («En Contacto 787 Tv»). Más largos primero. */
  nameWhitelist: string[];
  headlineMaxWords: number;
  headlineMaxChars: number;
  /**
   * Correos «Primera plana»: la prosa no lleva cifras del paquete de hechos.
   * Con esta bandera el lint marca `cifra_en_prosa` y solo deja pasar los
   * números de `proseNumbers`.
   */
  editorial?: boolean;
  /**
   * Solo editorial: números que la prosa SÍ puede escribir porque son parte
   * del hecho y constan en el texto de las muestras («13 medidas», «2.5
   * millones»), más los días del mes del periodo y la ventana. No incluye los
   * valores del paquete de hechos: un conteo de menciones no es un hecho.
   */
  proseNumbers?: Set<string>;
  /** Solo editorial: porcentajes que aparecen en el texto de las muestras (son del hecho, no de las menciones). */
  samplePercents?: Set<string>;
  /**
   * Solo editorial: autores de COMENTARIOS en publicaciones de la agencia
   * (ciudadanos particulares). El texto no los nombra: «un usuario en
   * Facebook». No entra quien además firma una nota o una publicación propia
   * (un medio o una figura pública que comentó).
   */
  privateNames?: string[];
}

export interface BuildLintContextOptions {
  /** Perfil editorial (correos `daily` y `weekly`). */
  editorial?: boolean;
}

function numKey(n: number): string[] {
  const s = String(n);
  const a = String(Math.abs(n));
  return [s, a];
}

/**
 * Contexto del lint: valores de los hechos (y su valor absoluto), la ventana
 * («7»), los días del mes del periodo y de las fechas de las muestras y sus
 * publicaciones originales, y la lista blanca de nombres propios con dígitos
 * tomada de autores, fuentes, páginas, tópicos y tokens alfanuméricos de las muestras.
 */
export function buildLintContext(pkg: FactPackage, samples: AnnotatedSampleSet, extraNames: string[] = [], opts: BuildLintContextOptions = {}): LintContext {
  const allowed = new Set<string>();
  // Solo editorial: lo que la prosa puede escribir (números de las muestras y fechas).
  const prose = new Set<string>();
  const percents = new Set<string>();
  const addNumber = (set: Set<string>, raw: string) => {
    const n = raw.replace(/[.,]+$/, '');
    if (!n) return;
    set.add(n); set.add(n.replace(/,/g, '')); set.add(n.replace(',', '.'));
  };
  for (const f of Object.values(pkg.facts)) numKey(f.value).forEach((k) => allowed.add(k));
  allowed.add('7');
  allowed.add(String(pkg.windowDays));
  // INT-01: «a 14 días», «a 28 días» son las ventanas del nivel, no cifras sin fuente.
  if (pkg.facts.level_14_neg_pct) allowed.add('14');
  if (pkg.facts.level_28_neg_pct) allowed.add('28');
  const ymds = new Set<string>(pkg.seriesDates);
  const names = new Set<string>(extraNames.filter((n) => /\d/.test(n)));
  // Solo editorial: quién comentó (particulares) y quién firmó una nota o una publicación (voces públicas).
  const commenters = new Set<string>();
  const publicVoices = new Set<string>();
  for (const s of allSamples(samples)) {
    const who = (s.author ?? '').trim();
    if (who) (s.isComment ? commenters : publicVoices).add(who.toLowerCase());
    if (s.parent?.author) publicVoices.add(s.parent.author.trim().toLowerCase());
    ymds.add(s.dayYmd);
    if (s.parent?.dayYmd) ymds.add(s.parent.dayYmd);
    for (const n of [s.author, s.source, s.parent?.author, s.topic]) if (n && /\d/.test(n)) names.add(n);
    const body = `${s.text} ${s.parent?.text ?? ''}`;
    // Tokens que empiezan por letra o # y llevan dígitos (COVID-19, #PR2026, WAPA4): son nombres, no cifras.
    for (const tok of body.match(/[^\s,.;:()«»"“”¡!¿?]+/g) ?? []) {
      if (/^[#@]?\p{L}/u.test(tok) && /\d/.test(tok) && (tok.match(/\p{L}/gu) ?? []).length >= 2) names.add(tok);
    }
    // Leyes, proyectos, órdenes y carreteras citados en las muestras («Ley 60», «PR-52»).
    for (const m of body.matchAll(/(?<![\p{L}])(?:Ley|Proyecto(?: de la Cámara| del Senado)?|Resolución(?: Conjunta)?|Orden Ejecutiva|Carretera|PR)[\s-]*(?:núm\.\s*|número\s*)?\d+(?:-\d+)?/gu)) {
      names.add(m[0]);
    }
    if (opts.editorial) {
      for (const m of body.matchAll(NUMBER_RE)) addNumber(prose, m[0]);
      // «trece medidas» en la muestra permite «13 medidas» en el texto.
      for (const n of numberWordsAsDigits(body)) prose.add(n);
      for (const n of percentTokens(body)) percents.add(n);
    }
  }
  for (const f of Object.values(pkg.facts)) {
    for (const m of f.label.matchAll(/«([^»]+)»/g)) if (/\d/.test(m[1])) names.add(m[1]);
  }
  for (const y of ymds) { const d = Number(y.slice(8, 10)); if (d) { allowed.add(String(d)); prose.add(String(d)); } }
  const ctx: LintContext = {
    allowedNumbers: allowed,
    nameWhitelist: Array.from(names).sort((a, b) => b.length - a.length),
    headlineMaxWords: HEADLINE_MAX_WORDS,
    headlineMaxChars: HEADLINE_MAX_CHARS,
  };
  if (opts.editorial) {
    // «los últimos 7 días» es la ventana, no un conteo.
    prose.add('7');
    prose.add(String(pkg.windowDays));
    ctx.editorial = true;
    ctx.proseNumbers = prose;
    ctx.samplePercents = percents;
    // Un nombre de una sola palabra corta («Ana») no identifica a nadie y daría falsos positivos.
    ctx.privateNames = Array.from(commenters)
      .filter((n) => !publicVoices.has(n) && (n.includes(' ') || n.length >= 6))
      .sort((a, b) => b.length - a.length);
  }
  return ctx;
}

export function stripTags(s: string): string {
  return (s ?? '').replace(/<[^>]+>/g, '');
}

export function countWords(s: string): number {
  return stripTags(s).trim().split(/\s+/).filter(Boolean).length;
}

/**
 * En un texto ya rellenado, porcentajes con signo junto a una palabra que ya
 * dice el sentido. `contradice`: el signo es el contrario («subió -18 %»).
 * `signo_doble`: coincide y el signo sobra («bajó -18 %», «+56 % más»); desde
 * INT-02 `fillPlaceholders` ya no los produce, así que solo aparecen en textos
 * anteriores.
 */
export function findSignedDirections(text: string): Array<{ quote: string; kind: 'contradice' | 'signo_doble' }> {
  const out: Array<{ quote: string; kind: 'contradice' | 'signo_doble' }> = [];
  for (const m of text.matchAll(/([+\-−])\s?\d[\d.,]*\s?%/gu)) {
    const said = statedDirection(text.slice(0, m.index!), text.slice(m.index! + m[0].length));
    if (said) out.push({ quote: m[0], kind: (said === 'up') === (m[1] === '+') ? 'signo_doble' : 'contradice' });
  }
  return out;
}

/** Solo las contradicciones: lo que el lint trata como defecto duro. */
export function findSignContradictions(text: string): string[] {
  return findSignedDirections(text).filter((x) => x.kind === 'contradice').map((x) => x.quote);
}

/** Lint de un texto ya rellenado (sin marcadores). Port de `code_lint`. */
export function codeLint(text: string, where: string, ctx: LintContext): CodeDefect[] {
  const probs: CodeDefect[] = [];
  let txt = stripTags(text ?? '');
  // Editorial: un ciudadano particular no se nombra (antes de quitar los nombres con dígitos: un usuario puede llevarlos).
  if (ctx.editorial && ctx.privateNames?.length) {
    const low = txt.toLowerCase();
    for (const name of ctx.privateNames) {
      const at = low.indexOf(name);
      if (at < 0) continue;
      const before = at > 0 ? low[at - 1] : ' ';
      const after = low[at + name.length] ?? ' ';
      if (/[\p{L}\p{N}_]/u.test(before) || /[\p{L}\p{N}_]/u.test(after)) continue;
      probs.push({ where, type: 'particular_nombrado', quote: txt.slice(at, at + name.length), severity: 'hard' });
    }
  }
  for (const m of txt.match(/\{\{[^{}]*\}\}/g) ?? []) probs.push({ where, type: 'marcador_invalido', quote: m, severity: 'hard' });
  txt = txt.replace(/\{\{[^{}]*\}\}/g, ' ');
  for (const nm of ctx.nameWhitelist) txt = txt.split(nm).join(' ');
  for (const v of findVetoed(txt)) probs.push({ where, type: 'tono_dramatico', quote: v, severity: 'hard' });
  for (const q of findSignContradictions(txt)) probs.push({ where, type: 'direccion_contradice_cifra', quote: q, severity: 'hard' });
  let clean = txt.replace(DATE_RE, ' ').replace(YEAR_RE, ' ');
  // Editorial: la prosa solo escribe números que constan en las muestras (o
  // fechas); la comparación del semanal puede llevar además su marcador ya relleno.
  const editorial = !!ctx.editorial;
  const comparison = isComparisonUnit(where);
  if (editorial) {
    if (!comparison) {
      for (const q of findProseFigures(txt, { samplePercents: ctx.samplePercents })) probs.push({ where, type: 'cifra_en_prosa', quote: q, severity: 'hard' });
    }
    // Una hora («8:30») no es una cifra.
    clean = clean.replace(TIME_RE, ' ');
  }
  const has = (set: Set<string> | undefined, n: string) => !!set && (set.has(n) || set.has(n.replace(/,/g, '')) || set.has(n.replace(',', '.')));
  for (const n of clean.match(NUMBER_RE) ?? []) {
    const n2 = n.replace(/[.,]+$/, '');
    if (!n2) continue;
    const ok = editorial
      ? has(ctx.proseNumbers, n2) || (comparison && has(ctx.allowedNumbers, n2))
      : has(ctx.allowedNumbers, n2);
    if (!ok) probs.push({ where, type: 'cifra_sin_fuente', quote: n2, severity: 'hard' });
  }
  return probs;
}

/** Largo del titular (spec 9.1 regla 5): aviso para el corrector. */
export function headlineLengthDefects(headline: string, ctx: LintContext): CodeDefect[] {
  const words = countWords(headline);
  const chars = stripTags(headline).trim().length;
  if (words > ctx.headlineMaxWords || chars > ctx.headlineMaxChars) {
    return [{ where: 'titular', type: 'titular_largo', quote: `${words} palabras, ${chars} caracteres`, severity: 'soft' }];
  }
  return [];
}

/** Lint de todo el borrador rellenado. Port de `lint_draft` + largo del titular. */
export function lintDraft(d: Draft, ctx: LintContext): CodeDefect[] {
  const probs: CodeDefect[] = [];
  for (const u of listDraftUnits(d)) probs.push(...codeLint(u.text, u.where, ctx));
  probs.push(...headlineLengthDefects(d.headline, ctx));
  return probs;
}

export const hardDefects = (ds: CodeDefect[]) => ds.filter((d) => d.severity === 'hard');
