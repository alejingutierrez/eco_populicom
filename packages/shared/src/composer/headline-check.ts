/**
 * Chequeo por código del titular que se envía (INT-02, cierre).
 *
 * El revisor por modelo solo lee el primer borrador. El titular que escribe el
 * corrector salía sin más control que cifras, vetadas y largo, y los defectos
 * reales de titular eran de un tipo que ese control no ve: afirmar que algo NO
 * pasó, que fue lo único o lo más grande, o que subió o bajó, sin un hecho del
 * paquete que lo respalde.
 *
 * Reglas (función pura, sobre el titular ya rellenado):
 *
 *   R1 `titular_ausencia_sin_respaldo` (dura): «sin críticas», «sin generar
 *      reacciones», «no hubo…», «ningún medio», «sin noticias nuevas». Solo
 *      pasa si un hecho lo respalda: el total en cero, o las negativas en cero
 *      cuando lo que se niega son críticas.
 *   R2 `titular_superlativo_sin_respaldo` (dura): «la semana más tranquila del
 *      mes», «récord» de menciones, «lo único», «solo se habló de». El paquete
 *      no trae series de otros meses ni cuenta de qué se habló. «El día con
 *      menos menciones» sí se puede comprobar contra la serie de 7 días.
 *   R3 `titular_direccion_contra_cifra` (dura): un verbo de dirección aplicado
 *      al volumen, las menciones o las críticas en sentido contrario al de la
 *      variación del periodo, o sin periodo previo con qué comparar.
 *   R4 `titular_dominio_sin_respaldo` (aviso): «concentra», «domina»,
 *      «acapara». En la prueba retroactiva (89 correos, nov-2026) las seis
 *      veces que salió en un titular enviado la afirmación se sostenía, así
 *      que no es dura ni hace correr al corrector: queda como aviso.
 *   R5 `titular_sin_ancla` (aviso): un nombre propio del titular que el cuerpo
 *      no menciona.
 *
 * Lo que va entre comillas es cita o nombre de un asunto, no prosa del
 * redactor: no se revisa («aumento salarial», DF 23-nov-2026).
 */
import type { FactPackage } from './facts';
import { DIRECTION_RE, QUOTED_NAME_RE } from './interpretation';
import { listDraftUnits, stripTags } from './lint';
import { deterministicHeadline, type SafetyNetLogEntry } from './safety-net';
import type { CodeDefect, CodeDefectType, Draft } from './types';

export interface HeadlineCheckContext {
  pkg: FactPackage;
  /** `day` para el Diario; `period` para el Semanal y las superficies web. */
  scope: 'day' | 'period';
  /** Borrador ya rellenado del que sale el cuerpo (para el ancla). Sin él no se revisa R5. */
  body?: Draft | null;
  /** Nombre y siglas de la agencia: no piden ancla. */
  agencyNames?: Array<string | null | undefined>;
  /** Correos «Primera plana»: el titular determinista de reemplazo no lleva cifras. */
  editorial?: boolean;
}

const HARD_TYPES: readonly CodeDefectType[] = ['titular_ausencia_sin_respaldo', 'titular_superlativo_sin_respaldo', 'titular_direccion_contra_cifra'];

const B = '(?<![\\p{L}\\p{N}])'; // inicio de palabra
const E = '(?![\\p{L}\\p{N}])'; // fin de palabra
const re = (src: string, flags = 'iu') => new RegExp(src, flags);

/** Citas y nombres entre comillas fuera; sin HTML; espacios simples. */
function prose(headline: string): string {
  return stripTags(headline ?? '')
    .normalize('NFC')
    .replace(QUOTED_NAME_RE, ' ')
    .replace(/“[^”]*”/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------ R1 ausencia

/** Sustantivos de la conversación: lo que un titular puede decir que «no hubo». */
const CONV = 'menci[oó]n(?:es)?|cr[ií]ticas?|quejas?|cuestionamientos?|reacci[oó]n(?:es)?|comentarios?|cobertura|ecos?|repercusi[oó]n(?:es)?|noticias?|novedad(?:es)?|desarrollos?|publicaciones|publicaci[oó]n|actividad|conversaci[oó]n|notas|voces';
const QUALIF = '(?:(?:ning[uú]n[ao]?s?|nuev[ao]s?|mayor(?:es)?|grandes?|much[ao]s?|m[aá]s|otr[ao]s?|alg[uú]n[ao]?s?)\\s+)*';
/** «sin noticias nuevas», «sin reacciones visibles»: el adjetivo entra en la cita. */
const TAIL = '(?:\\s+(?:nuev[ao]s?|visibles?|p[uú]blic[ao]s?))?';
const ABSENCE_RES: readonly RegExp[] = [
  re(`${B}sin\\s+(?:(?:generar|provocar|recibir|registrar|causar|suscitar|tener|dejar|sumar)\\s+)?${QUALIF}(${CONV})${E}${TAIL}`),
  re(`${B}no\\s+(?:hubo|hay|hab[ií]a|se\\s+registr(?:ó|aron|a|an)|se\\s+report(?:ó|aron)|gener(?:ó|aron|a)|provoc(?:ó|aron|a)|recibi(?:ó|eron)|tuvo|tuvieron|dej(?:ó|aron))\\s+${QUALIF}(${CONV})${E}${TAIL}`),
  re(`${B}no\\s+de\\s+${QUALIF}(${CONV})${E}${TAIL}`),
  re(`${B}ning[uú]n[ao]?\\s+(medio|menci[oó]n|cr[ií]tica|comentario|reacci[oó]n|nota|noticia|publicaci[oó]n|queja|voz)${E}`),
  re(`${B}nadie\\s+(?:lo\\s+|la\\s+|le\\s+|se\\s+)?(coment|reaccion|respond|critic|habl|cubri|public|pronunci)\\p{L}*`),
];

const isNegNoun = (w: string) => /^(cr[ií]tic|queja|cuestionamiento)/iu.test(w);

/** Hechos del alcance: total y negativas del día (Diario) o del periodo. */
function scopeCounts(ctx: HeadlineCheckContext, text: string): { total: number | null; neg: number | null } {
  const f = ctx.pkg.facts;
  const week = ctx.scope === 'period' || !f.day_total || /(?<![\p{L}])(semana|periodo|siete d[ií]as)(?![\p{L}])/iu.test(text);
  const v = (id: string) => (f[id] ? f[id].value : null);
  return week ? { total: v('week_total'), neg: v('week_neg') } : { total: v('day_total'), neg: v('day_neg') };
}

function absenceDefects(text: string, ctx: HeadlineCheckContext): CodeDefect[] {
  const out: CodeDefect[] = [];
  const { total, neg } = scopeCounts(ctx, text);
  for (const r of ABSENCE_RES) {
    const m = text.match(r);
    if (!m) continue;
    // Sin menciones no hubo nada de lo demás; sin negativas no hubo críticas.
    const backed = total === 0 || (isNegNoun(m[1] ?? '') && neg === 0);
    if (!backed) out.push({ where: 'titular', type: 'titular_ausencia_sin_respaldo', quote: m[0], severity: 'hard' });
  }
  return out.slice(0, 1);
}

// ------------------------------------------------------------------ R2 superlativo y exclusividad

const DAY_WORD = 'd[ií]a|jornada|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo';
/** «el día con menos menciones», «el más activo de la semana», «día pico»: se comprueba contra la serie. */
const RANK_RES: ReadonlyArray<{ re: RegExp; dir: (m: RegExpMatchArray) => 'max' | 'min' }> = [
  { re: re(`${B}(?:d[ií]a|jornada)\\s+(?:de|con)\\s+(m[aá]s|mayor|menos|menor)\\s+(?:menciones|volumen|actividad|conversaci[oó]n)${E}`), dir: (m) => (/^m[aá]|^may/i.test(m[1]) ? 'max' : 'min') },
  { re: re(`${B}(?:el|la)\\s+(m[aá]s|menos)\\s+(activ[oa]|movid[oa]|tranquil[oa]|callad[oa]|silencios[oa]|baj[oa]|alt[oa])\\s+de\\s+la\\s+semana${E}`), dir: (m) => {
    const more = /^m[aá]/i.test(m[1]);
    const busy = /^(activ|movid|alt)/i.test(m[2]);
    return more === busy ? 'max' : 'min';
  } },
  { re: re(`${B}(?:d[ií]a\\s+pico|pico\\s+de\\s+la\\s+semana)${E}`), dir: () => 'max' },
];
const PERIOD = 'mes|año|trimestre|semestre|cuatrienio|d[eé]cada|historia|administraci[oó]n|temporada';
const SUPERLATIVE_RES: readonly RegExp[] = [
  re(`${B}(?:m[aá]s|menos|mayor|menor|peor|mejor)${E}[^,;:.]{0,40}?${B}(?:del|de\\s+la|en\\s+lo\\s+que\\s+va\\s+del?|en\\s+todo\\s+el|en\\s+toda\\s+la)\\s+(?:${PERIOD})${E}`),
  re(`${B}(?:la|una|su|esta)\\s+semana\\s+(?:m[aá]s|menos|peor|mejor)${E}`),
  re(`${B}(?:el|un|su|este)\\s+(?:mes|año)\\s+(?:m[aá]s|menos|peor|mejor)${E}`),
  re(`${B}(?:m[aá]ximo|m[ií]nimo)\\s+hist[oó]rico${E}`),
  re(`${B}nunca\\s+antes${E}`),
];
/** Solo cuentan si el titular habla de la conversación («récord de exportaciones» es de la fuente). */
const CONV_SUPERLATIVE_RE = re(`${B}(?:r[eé]cord|sin\\s+precedentes?)${E}`);
const CONV_SUBJECT_RE = /(?<![\p{L}])(volumen|menciones|conversaci[oó]n|cr[ií]ticas|negatividad|cobertura)(?![\p{L}])/iu;
const EXCLUSIVE_RES: readonly RegExp[] = [
  re(`${B}solo\\s+se\\s+habl(?:a|ó|aba)\\s+de${E}`),
  re(`${B}(?:el|la|lo)\\s+[uú]nic[oa]\\s+(tema|asunto|noticia|actividad|que|menci[oó]n|cr[ií]tica|publicaci[oó]n)${E}`),
  re(`${B}gir(?:a|ó|aron)\\s+(?:casi\\s+)?(?:por\\s+completo|exclusivamente|[uú]nicamente)\\s+en\\s+torno${E}`),
];

function seriesExtremes(ctx: HeadlineCheckContext): { day: number; max: number; min: number } | null {
  const f = ctx.pkg.facts;
  const vals = ctx.pkg.seriesDates.map((d) => f[`series_${d}`]?.value).filter((v): v is number => typeof v === 'number');
  if (!f.day_total || vals.length < 2) return null;
  return { day: f.day_total.value, max: Math.max(...vals), min: Math.min(...vals) };
}

function superlativeDefects(text: string, ctx: HeadlineCheckContext): CodeDefect[] {
  const bad = (quote: string): CodeDefect => ({ where: 'titular', type: 'titular_superlativo_sin_respaldo', quote, severity: 'hard' });
  for (const r of SUPERLATIVE_RES) {
    const m = text.match(r);
    if (m) return [bad(m[0])];
  }
  const cs = text.match(CONV_SUPERLATIVE_RE);
  if (cs && CONV_SUBJECT_RE.test(text)) return [bad(cs[0])];
  for (const r of EXCLUSIVE_RES) {
    const m = text.match(r);
    if (!m) continue;
    // «la única mención» con una sola mención sí tiene respaldo.
    const { total, neg } = scopeCounts(ctx, text);
    const noun = m[1] ?? '';
    const backed = (/^menci/i.test(noun) && total === 1) || (/^cr[ií]tic/i.test(noun) && neg === 1);
    if (!backed) return [bad(m[0])];
  }
  // Posición del día en la semana: solo el Diario, que es el que resume un día.
  if (ctx.scope === 'day') {
    const ext = seriesExtremes(ctx);
    for (const { re: r, dir } of RANK_RES) {
      const m = text.match(r);
      if (!m) continue;
      if (!ext) return [bad(m[0])];
      const ok = dir(m) === 'max' ? ext.day === ext.max : ext.day === ext.min;
      if (!ok) return [bad(m[0])];
    }
  }
  return [];
}

// ------------------------------------------------------------------ R3 dirección

/** Además de los verbos de `DIRECTION_RE`: «el feriado reduce el volumen», «frenó las menciones». */
const EXTRA_DOWN = 'reduc(?:e|en)|redujo|redujeron|fren(?:a|an|ó|aron)';
const HEADLINE_DIRECTION_RE = re(`${DIRECTION_RE.source}|${B}(${EXTRA_DOWN})${E}`, 'giu');
const UP_VERB_RE = /^(sub|aument|crec|se\s+duplic|se\s+triplic)/iu;
const NEG_SUBJECT = 'cr[ií]ticas?|negativ\\p{L}*|quejas?';
const POS_SUBJECT = 'positiv\\p{L}*|elogios?';
const TOTAL_SUBJECT = 'volumen|menciones|conversaci[oó]n|actividad';
const DIR_SUBJECT_RE = re(`${B}(?:(${NEG_SUBJECT})|(${POS_SUBJECT})|(${TOTAL_SUBJECT}))${E}`, 'giu');
/** «una baja actividad», «de baja intensidad»: adjetivo, no verbo. */
const ADJ_BEFORE_RE = /(?:^|\s)(?:de|una|con|muy|tan|m[aá]s|en|a\s+la|la)\s*$/iu;

type Subject = 'neg' | 'pos' | 'total';

/** Variación real del sujeto en el alcance; `null` si no hay con qué comparar. */
function actualDelta(ctx: HeadlineCheckContext, subject: Subject, text: string): number | null {
  const f = ctx.pkg.facts;
  const week = ctx.scope === 'period' || !f.day_total || /(?<![\p{L}])(semana|periodo)(?![\p{L}])/iu.test(text);
  if (week) {
    if (!f.prev_week_total) return null;
    const id = subject === 'total' ? 'week_total_delta_abs' : `week_${subject}_delta_abs`;
    return f[id] ? f[id].value : null;
  }
  if (!f.prev_day_total) return null;
  if (subject === 'total') return f.day_delta_abs ? f.day_delta_abs.value : null;
  const i = ctx.pkg.seriesDates.indexOf(ctx.pkg.dayYmd);
  const prev = i > 0 ? f[`series_${ctx.pkg.seriesDates[i - 1]}_${subject}`] : undefined;
  const cur = f[`day_${subject}`];
  return prev && cur ? cur.value - prev.value : null;
}

function directionDefects(text: string, ctx: HeadlineCheckContext): CodeDefect[] {
  for (const m of text.matchAll(HEADLINE_DIRECTION_RE)) {
    const verb = m[0];
    const at = m.index ?? 0;
    if (/^baj(a|an)$/iu.test(verb) && ADJ_BEFORE_RE.test(text.slice(0, at))) continue;
    // El sujeto tiene que estar junto al verbo: misma cláusula y a pocas palabras.
    const clauseStart = Math.max(...[';', ':', ',', '—'].map((c) => text.lastIndexOf(c, at))) + 1;
    const ends = [';', ':', ',', '—'].map((c) => text.indexOf(c, at)).filter((i) => i >= 0);
    const clause = text.slice(clauseStart, ends.length ? Math.min(...ends) : undefined);
    const vAt = at - clauseStart;
    let subject: Subject | null = null;
    let best = Infinity;
    for (const s of clause.matchAll(DIR_SUBJECT_RE)) {
      // Lo que queda entre el verbo y el sujeto: «bajaron las menciones» (1 palabra),
      // «las menciones del DDEC bajaron» (2). Una «y» en medio es otra oración.
      const sAt = s.index ?? 0;
      const between = sAt < vAt ? clause.slice(sAt + s[0].length, vAt) : clause.slice(vAt + verb.length, sAt);
      const words = between.trim().split(/\s+/).filter(Boolean);
      if (words.length > 3 || words.some((w) => /^(y|e|o|pero|que|mientras)$/iu.test(w))) continue;
      if (words.length < best) { best = words.length; subject = s[1] ? 'neg' : s[2] ? 'pos' : 'total'; }
    }
    if (!subject) continue;
    const delta = actualDelta(ctx, subject, text);
    const saysUp = UP_VERB_RE.test(verb);
    if (delta === null || delta === 0 || saysUp !== delta > 0) {
      return [{ where: 'titular', type: 'titular_direccion_contra_cifra', quote: verb, severity: 'hard' }];
    }
  }
  return [];
}

// ------------------------------------------------------------------ R4 dominio (aviso)

const DOMINANCE_RE = re(`${B}(?:concentr(?:a|an|ó|aron)|domin(?:a|an|ó|aron|ad[oa]s?)|acapar(?:a|an|ó|aron)|monopoliz(?:a|an|ó|aron)|centro\\s+de\\s+la\\s+conversaci[oó]n)${E}`);

function dominanceDefects(text: string): CodeDefect[] {
  const m = text.match(DOMINANCE_RE);
  return m ? [{ where: 'titular', type: 'titular_dominio_sin_respaldo', quote: m[0], severity: 'soft' }] : [];
}

// ------------------------------------------------------------------ R5 ancla (aviso)

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Palabras con mayúscula que no son nombre propio: días festivos y tratamientos van por el cuerpo igual. */
const NOT_A_NAME = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'y', 'en', 'al']);

/** Nombres propios del titular: palabras con mayúscula inicial o siglas. La primera palabra solo si es sigla o la sigue otra mayúscula. */
export function headlineProperNames(headline: string): string[] {
  const words = prose(headline).split(/[\s–—/]+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  const isCap = (w: string | undefined) => !!w && /^\p{Lu}/u.test(w) && !NOT_A_NAME.has(w.toLowerCase());
  const isAcronym = (w: string) => /^[\p{Lu}\p{N}]{2,}$/u.test(w);
  const out: string[] = [];
  words.forEach((w, i) => {
    if (!isCap(w) || w.length < 3) return;
    // Tras «:» o «;» empieza otra oración: su primera palabra tampoco cuenta por sí sola.
    if (i === 0 && !isAcronym(w) && !isCap(words[1])) return;
    out.push(w);
  });
  return Array.from(new Set(out));
}

function anchorDefects(headline: string, ctx: HeadlineCheckContext): CodeDefect[] {
  if (!ctx.body) return [];
  const body = fold(listDraftUnits(ctx.body).filter((u) => u.kind !== 'headline').map((u) => stripTags(u.text)).join(' \n '));
  if (!body.trim()) return [];
  const own = (ctx.agencyNames ?? []).filter((n): n is string => !!n).map(fold);
  const missing = headlineProperNames(headline).filter((n) => {
    const k = fold(n);
    return !own.some((o) => o.split(/\s+/).includes(k) || o === k) && !body.includes(k);
  });
  return missing.map((n) => ({ where: 'titular', type: 'titular_sin_ancla' as const, quote: n, severity: 'soft' as const }));
}

// ------------------------------------------------------------------ API

/** Defectos del titular ya rellenado. Los duros son R1 a R3; R4 y R5 son avisos. */
export function headlineDefects(headline: string, ctx: HeadlineCheckContext): CodeDefect[] {
  const text = prose(headline);
  if (!text) return [];
  return [
    ...absenceDefects(text, ctx),
    ...superlativeDefects(text, ctx),
    ...directionDefects(text, ctx),
    ...dominanceDefects(text),
    ...anchorDefects(headline, ctx),
  ];
}

export const hardHeadlineDefects = (ds: CodeDefect[]) => ds.filter((d) => HARD_TYPES.includes(d.type));

export interface EnforceHeadlineOptions extends Omit<HeadlineCheckContext, 'body'> {
  /**
   * Titular del redactor ya rellenado, si quien llama comprobó que está limpio
   * (lint, largo, nivel y revisor por modelo). `null` si no se puede usar.
   */
  writerHeadline?: string | null;
}

/**
 * Última palabra sobre el titular, después de la red de seguridad: si tiene un
 * defecto duro se vuelve al del redactor (si pasa estas mismas reglas) o, si
 * no, al determinista. Queda en el registro con el antes (`text`), el después
 * (`after`) y las razones. Los avisos del titular que queda se devuelven
 * aparte. Determinista: el re-relleno de una composición guardada da lo mismo.
 */
export function enforceHeadline(draft: Draft, opts: EnforceHeadlineOptions): { draft: Draft; log: SafetyNetLogEntry[]; warnings: CodeDefect[] } {
  const check = (h: string, body: Draft) => headlineDefects(h, { ...opts, body });
  const found = check(draft.headline, draft);
  const hard = hardHeadlineDefects(found);
  if (!hard.length) return { draft, log: [], warnings: found };

  const writer = (opts.writerHeadline ?? '').trim();
  const useWriter = !!writer && writer !== draft.headline.trim() && hardHeadlineDefects(check(writer, draft)).length === 0;
  const after = useWriter ? writer : deterministicHeadline(opts.pkg, opts.scope, { editorial: opts.editorial });
  const out: Draft = { ...draft, headline: after };
  return {
    draft: out,
    log: [{ action: useWriter ? 'titular_revertido' : 'titular_reemplazado', where: 'titular', text: draft.headline, after, reasons: hard }],
    warnings: check(after, out).filter((d) => !HARD_TYPES.includes(d.type)),
  };
}

/** Texto que explica al corrector qué hacer con cada defecto de este módulo. */
export const HEADLINE_DEFECT_HELP = `
- defecto de código 'titular_ausencia_sin_respaldo': el titular afirma que algo NO pasó («sin críticas», «sin generar reacciones», «sin noticias nuevas», «ningún medio») y ningún hecho del paquete lo respalda con un conteo en cero. Reescribe el titular contando lo que SÍ pasó, con sujeto y verbo literal. No lo sustituyas por otra ausencia.
- defecto de código 'titular_superlativo_sin_respaldo': el titular dice que algo fue lo único, lo más o lo menos de un mes, un año u otro periodo que el paquete no cubre («la semana más tranquila del mes», «récord», «solo se habló de»), o le da al día una posición en la semana que la serie no confirma. Quita esa comparación y cuenta el hecho.
- defecto de código 'titular_direccion_contra_cifra': el titular dice que el volumen, las menciones o las críticas suben o bajan y la variación del periodo dice lo contrario, o no hay periodo previo con qué comparar. Quita el verbo de dirección del titular; la variación va en el párrafo, con su marcador y con el nivel.`;
