/**
 * Red de seguridad (spec 10.1 etapa 5 y 10.4). Nunca bloquea el envío: quita
 * la frase, viñeta o insight con defectos de código que sobrevivieron al
 * corrector y reemplaza un titular reprobado por uno determinista. Todo lo
 * que quita queda en el registro. Port de `safety_net` del prototipo.
 */
import type { FactPackage } from './facts';
import { codeLint, countWords, hardDefects, headlineLengthDefects, mapDraft, stripTags, type DraftUnitKind, type LintContext } from './lint';
import type { CodeDefect, Draft } from './types';

export type SafetyNetAction =
  | 'frase_removida'
  | 'item_removido'
  | 'titular_reemplazado'
  | 'parrafo_reemplazado'
  | 'titular_revertido'
  | 'nivel_añadido'
  | 'aviso';

export interface SafetyNetLogEntry {
  action: SafetyNetAction;
  where: string;
  /** Texto antes del cambio. */
  text: string;
  /** Texto después del cambio: con marcadores en la red de nivel (`enforceLevelRules`); ya rellenado en la del titular (`enforceHeadline`). */
  after?: string;
  reasons: CodeDefect[];
}

/** Un titular largo se tolera (va como aviso) salvo que pase de estos límites. */
export const HEADLINE_HARD_MAX_WORDS = 24;
export const HEADLINE_HARD_MAX_CHARS = 150;

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Reemplazos deterministas de un correo editorial: sin cifras (las cifras viven en las tarjetas). */
export interface DeterministicOptions {
  editorial?: boolean;
}

/**
 * Titular determinista: «<Día>: N menciones, X negativas y Y positivas».
 * Sus cifras salen del paquete, así que pasa el lint.
 *
 * En un correo editorial el titular no lleva conteos: «Resumen del domingo 6
 * de diciembre» / «Resumen del lunes 30 de noviembre al domingo 6 de diciembre».
 */
export function deterministicHeadline(pkg: FactPackage, scope: 'day' | 'period' = 'day', opts: DeterministicOptions = {}): string {
  const f = pkg.facts;
  if (opts.editorial) {
    if (scope === 'day' && f.day_total) return `Resumen del ${pkg.dayLabel}`;
    return pkg.startLabel === pkg.endLabel ? `Resumen del ${pkg.endLabel}` : `Resumen del ${pkg.startLabel} al ${pkg.endLabel}`;
  }
  if (scope === 'day' && f.day_total) {
    return `${capitalize(pkg.dayLabel)}: ${f.day_total.display} menciones, ${f.day_neg.display} negativas y ${f.day_pos.display} positivas`;
  }
  const head = pkg.startLabel === pkg.endLabel ? capitalize(pkg.endLabel) : `Del ${pkg.startLabel} al ${pkg.endLabel}`;
  return `${head}: ${f.week_total?.display ?? '0'} menciones, ${f.week_neg?.display ?? '0'} negativas y ${f.week_pos?.display ?? '0'} positivas`;
}

/**
 * Párrafo determinista para cuando no queda texto utilizable.
 *
 * En un correo editorial no puede ser un párrafo de cifras: es una oración
 * mínima, sin conteos, que no afirma nada que el código no sepa. Antes de
 * llegar a ella `compose` prueba el párrafo del borrador previo y el hecho del
 * hilo principal del analista.
 */
export function deterministicParagraph(pkg: FactPackage, scope: 'day' | 'period' = 'day', opts: DeterministicOptions = {}): string {
  const f = pkg.facts;
  if (opts.editorial) {
    const when = scope === 'day' && f.day_total ? `del ${pkg.dayLabel}` : pkg.startLabel === pkg.endLabel ? `del ${pkg.endLabel}` : `del ${pkg.startLabel} al ${pkg.endLabel}`;
    return `La conversación ${when} está resumida en las cifras y en los demás bloques de este correo.`;
  }
  if (scope === 'day' && f.day_total) {
    return `El ${pkg.dayLabel} hubo ${f.day_total.display} menciones pertinentes: ${f.day_neg.display} negativas, ${f.day_neu.display} neutrales y ${f.day_pos.display} positivas.`;
  }
  return `Entre el ${pkg.startLabel} y el ${pkg.endLabel} hubo ${f.week_total?.display ?? '0'} menciones pertinentes: ${f.week_neg?.display ?? '0'} negativas, ${f.week_neu?.display ?? '0'} neutrales y ${f.week_pos?.display ?? '0'} positivas.`;
}

/**
 * Divide un párrafo en oraciones. Un punto tras una inicial («Christian W.
 * Torres») o una abreviatura de tratamiento («Lcdo. Pérez») no cierra la
 * oración: al quitar una frase con defecto, la red dejaba el párrafo
 * empezando por «…el agrónomo Christian W.» (DF, 24-oct-2026).
 */
export function splitSentences(p: string): string[] {
  return (p ?? '')
    .split(/(?<=[.!?])(?<!(?:^|[\s(«"“])(?:\p{Lu}|Sr|Sra|Srta|Dr|Dra|Lcdo|Lcda|Lic|Ing|Hon|Prof|Rev|Gral|Cnel|Tte|núm|art)\.)\s+/u)
    .filter((s) => s.trim().length > 0);
}

// ------------------------------------------------------------------ viñetas con titular y poda por tipo de bloque

/**
 * Titular inicial de una viñeta de un correo editorial: «<strong>Titular</strong>
 * texto…». Mismo criterio que `splitLeadStrong` del render (`email/editorial`):
 * más de 14 palabras no es un titular, es énfasis al inicio del texto.
 * Devuelve el titular CON su etiqueta (`lead`) y el resto (`rest`).
 */
export function splitLead(text: string): { lead: string; rest: string } | null {
  const m = (text ?? '').match(/^\s*(<strong>[\s\S]*?<\/strong>)\s*[.:—–-]?\s*([\s\S]*)$/i);
  if (!m) return null;
  const title = stripTags(m[1]).trim().replace(/[.:]\s*$/, '');
  if (!title || title.split(/\s+/).length > 14) return null;
  return { lead: m[1], rest: m[2].trim() };
}

/**
 * ¿Esta oración se apoya en la anterior? «Lo informaron Jay Fonseca y Foro
 * Noticioso.», «Ese mismo día la licenciada advirtió…», «También lo difundió
 * el Gobierno.» Si la oración anterior se quita, esta queda coja: no dice de
 * qué habla o de qué día (Gobernadora, 6-dic-2026: tras quitar el verificador
 * la primera oración de un insight, el correo decía solo «Lo informaron Jay
 * Fonseca, Jugando Pelota Dura, Notiséis WIPR y Foro Noticioso.»).
 */
const DEPENDENT_START_RE = /^[«"“'‘(]?(?:(?:Lo|La|Los|Las)\s+(?:(?:inform|public|report|reseñ|difund|cubr|confirm|cit|anunci|señal|recog|compart|retom|replic|divulg|coment)(?:ó|aron|ió|ieron)|dijo|dijeron|hizo|hicieron)|(?:El|La)\s+(?:asunto|tema|caso)\s+(?:lleva|llevaba|registr|acumul|suma|sigue)|(?:La otra|El otro|Las otras|Los otros)(?![\p{L}])|(?:Ese|Esa|Esos|Esas|Dicho|Dicha|Dichos|Dichas|Esto|Eso|Ello)(?![\p{L}])|(?:Este|Esta|Estos|Estas)\s+(?!semana|mes|año|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|fin\s)|(?:También|Además|Asimismo|Tampoco|Igualmente|Luego|Después|Posteriormente|Allí|Ahí)(?![\p{L}])|(?:Por su parte|A su vez|En respuesta|Sin embargo|No obstante|Por ello|Por eso|Al respecto|Más tarde|El mismo día)(?![\p{L}]))/u;
const DEPENDENT_INSIDE_RE = /(?<![\p{L}])(?:(?:lo|la|los|las)\s+(?:cubr|inform|report|reseñ|difund|public|coment|recog|retom|replic)(?:ió|ieron|ó|aron)(?:\s+ampliamente)?\s*[.!?…]?\s*$|es[ea]\s+mism[oa]\s+(?:d[ií]a|semana|tarde|noche|mañana|fecha)|ese\s+d[ií]a|esa\s+(?:misma\s+)?(?:semana|fecha))(?![\p{L}])/iu;

export function dependsOnPreviousSentence(sentence: string): boolean {
  const t = stripTags(sentence ?? '').trim();
  return DEPENDENT_START_RE.test(t) || DEPENDENT_INSIDE_RE.test(t);
}

export interface PruneOptions {
  /**
   * Correos editoriales: una viñeta abre con su titular (`splitLead`). Si el
   * defecto está en el titular, o no queda cuerpo, se quita la viñeta entera:
   * un titular sin texto, o un texto sin su titular, no es una viñeta.
   */
  editorial?: boolean;
  /**
   * Quita también la oración que se apoyaba en una que se quitó, aunque el
   * bloque no sea editorial. La usa el verificador final: en la muestra del 3
   * al 10-dic-2026 dejó 5 bloques con una frase suelta («El asunto lleva 31
   * días abierto.», «Esas publicaciones se registraron…»).
   */
  dropDependents?: boolean;
}

export interface PruneResult {
  text: string;
  /** Lo que se quitó, con sus razones (una entrada por oración; una sola si se quitó el bloque entero). */
  removed: Array<{ text: string; reasons: CodeDefect[] }>;
  /** true si del bloque no queda nada. */
  emptied: boolean;
}

/**
 * Quita de un bloque las oraciones para las que `reasonsOf` devuelve razones,
 * respetando el tipo de bloque (`DraftUnitKind`):
 *
 *  - `paragraph` e `item`: se quita la oración; el resto queda.
 *  - `item` con titular inicial (solo `editorial`): ver `PruneOptions`.
 *  - `atomic` (atención, cada día pico): una oración con defecto vacía el bloque entero.
 *  - `slot` (asunto): igual; quien llama deja el '' en su sitio.
 *
 * Con `editorial`, además, la oración que se apoyaba en una que se quitó
 * («Lo informaron…», «Ese mismo día…») sale con ella (`dependsOnPreviousSentence`).
 *
 * `reasonsOf` recibe la oración, su índice dentro del cuerpo (−1 para el
 * titular inicial) y el cuerpo que se está partiendo. Sin `editorial` hace
 * exactamente lo que hacían las redes de INT-01 e INT-02: parte, filtra y une
 * con un espacio.
 */
export function pruneSentences(
  text: string,
  kind: DraftUnitKind,
  reasonsOf: (sentence: string, index: number, body: string) => CodeDefect[],
  opts: PruneOptions = {},
): PruneResult {
  const whole = (reasons: CodeDefect[]): PruneResult => ({ text: '', removed: [{ text, reasons }], emptied: true });
  const lead = opts.editorial && kind === 'item' ? splitLead(text) : null;
  const body = lead ? lead.rest : text;
  if (lead) {
    const onLead = reasonsOf(lead.lead, -1, body);
    if (onLead.length) return whole(onLead);
  }
  const kept: string[] = [];
  const removed: PruneResult['removed'] = [];
  let prevRemoved: CodeDefect[] | null = null;
  splitSentences(body).forEach((s, i) => {
    let reasons = reasonsOf(s, i, body);
    // Editorial: la oración que se apoyaba en una que se quitó sale con ella.
    if ((opts.editorial || opts.dropDependents) && !reasons.length && prevRemoved && dependsOnPreviousSentence(s)) {
      reasons = [{ where: prevRemoved[0].where, type: 'bloque_fuera_de_forma', quote: 'la oración dependía de la anterior, que se quitó', severity: 'hard' }];
    }
    prevRemoved = reasons.length ? reasons : null;
    if (reasons.length) removed.push({ text: s, reasons });
    else kept.push(s);
  });
  if (!opts.editorial) {
    const out = kept.join(' ');
    return { text: out, removed, emptied: !stripTags(out).trim() };
  }
  // Sin cambios, el texto queda tal cual (no se le toca ni un espacio).
  if (!removed.length) return { text, removed, emptied: !stripTags(text).trim() };
  if (kind === 'atomic' || kind === 'slot') return whole(removed.flatMap((r) => r.reasons));
  if (lead) return kept.length ? { text: `${lead.lead} ${kept.join(' ')}`, removed, emptied: false } : whole(removed.flatMap((r) => r.reasons));
  const out = kept.join(' ');
  return { text: out, removed, emptied: !stripTags(out).trim() };
}

export interface SafetyNetResult {
  draft: Draft;
  log: SafetyNetLogEntry[];
}

export interface SafetyNetOptions {
  /**
   * Solo editorial: párrafo que reemplaza a uno que quedó vacío (el del
   * borrador previo o el hecho del hilo principal del analista, ya limpios).
   * Sin él va `deterministicParagraph` sin cifras.
   */
  paragraphFallback?: string | null;
  /**
   * Solo editorial: titular del redactor ya rellenado, si quien llama comprobó
   * que nadie le marcó nada. Reemplaza a un titular reprobado antes de caer al
   * determinista, que en un correo editorial no dice qué pasó.
   */
  headlineFallback?: string | null;
}

export function safetyNet(d: Draft, pkg: FactPackage, ctx: LintContext, scope: 'day' | 'period' = 'day', opts: SafetyNetOptions = {}): SafetyNetResult {
  if (ctx.editorial) return editorialSafetyNet(d, pkg, ctx, scope, opts);
  const log: SafetyNetLogEntry[] = [];
  const bad = (t: string, where: string) => hardDefects(codeLint(t, where, ctx));

  const out = mapDraft(d, (text, where, kind) => {
    if (kind === 'paragraph') {
      const kept: string[] = [];
      for (const s of splitSentences(text)) {
        const p = bad(s, where);
        if (p.length) log.push({ action: 'frase_removida', where, text: s, reasons: p });
        else kept.push(s);
      }
      return kept.join(' ');
    }
    return text;
  });

  // Ítems: se quitan enteros. Se marcan con un centinela y luego se filtran.
  const REMOVED = '\u0000removed\u0000';
  const marked = mapDraft(out, (text, where, kind) => {
    if (kind !== 'item') return text;
    const p = bad(text, where);
    if (!text.trim()) return REMOVED;
    if (p.length) { log.push({ action: 'item_removido', where, text, reasons: p }); return REMOVED; }
    return text;
  });
  const keep = (xs: string[] | undefined) => (xs ?? []).filter((x) => x !== REMOVED);
  const final: Draft = { headline: marked.headline, paragraph: marked.paragraph, highlights: keep(marked.highlights) };
  if (marked.insights) {
    final.insights = { negative: keep(marked.insights.negative), neutral: keep(marked.insights.neutral), positive: keep(marked.insights.positive) };
  }
  if (marked.comparison) final.comparison = keep(marked.comparison);
  if (marked.sections) {
    final.sections = Object.fromEntries(Object.entries(marked.sections).map(([k, s]) => [k, { narrative: s.narrative, points: keep(s.points) }]));
  }

  // Párrafo vacío tras la limpieza: uno determinista para que el bloque no quede en blanco.
  if (!stripTags(final.paragraph).trim()) {
    const rep = deterministicParagraph(pkg, scope);
    log.push({ action: 'parrafo_reemplazado', where: 'párrafo', text: final.paragraph, reasons: [] });
    final.paragraph = rep;
  }

  // Titular: reprobado por código o vacío → determinista. Largo moderado → aviso.
  const hp = bad(final.headline, 'titular');
  const words = countWords(final.headline);
  const chars = stripTags(final.headline).trim().length;
  const grossLength = words > HEADLINE_HARD_MAX_WORDS || chars > HEADLINE_HARD_MAX_CHARS;
  if (!final.headline.trim() || hp.length || grossLength) {
    const reasons = hp.length ? hp : headlineLengthDefects(final.headline, ctx);
    log.push({ action: 'titular_reemplazado', where: 'titular', text: final.headline, reasons });
    final.headline = deterministicHeadline(pkg, scope);
  } else {
    const soft = headlineLengthDefects(final.headline, ctx);
    if (soft.length) log.push({ action: 'aviso', where: 'titular', text: final.headline, reasons: soft });
  }
  return { draft: final, log };
}

/**
 * Red de seguridad de un correo editorial. Hace lo mismo que la de siempre
 * (quita lo que el lint reprueba, nunca bloquea) con las reglas de «Primera
 * plana»:
 *
 *  - una viñeta pierde la oración con defecto y conserva su titular y el resto;
 *    sin cuerpo, o con el defecto en el titular, sale entera;
 *  - `attention` es todo o nada; un asunto que no se sostiene queda en '' en su
 *    sitio (la lista de asuntos nunca se acorta ni se reordena);
 *  - un bloque que queda vacío se queda vacío (el correo lo omite), salvo el
 *    párrafo, que recibe un reemplazo SIN cifras (el del borrador previo, el
 *    hecho del hilo principal del analista o el contexto, que sube a párrafo);
 *  - un titular reprobado vuelve al del redactor si estaba limpio y, si no, al
 *    determinista sin cifras.
 */
function editorialSafetyNet(d: Draft, pkg: FactPackage, ctx: LintContext, scope: 'day' | 'period', opts: SafetyNetOptions): SafetyNetResult {
  const log: SafetyNetLogEntry[] = [];
  const bad = (t: string, where: string) => hardDefects(codeLint(t, where, ctx));
  const REMOVED = '\u0000removed\u0000';

  const marked = mapDraft(d, (text, where, kind) => {
    if (kind === 'headline') return text;
    if (!stripTags(text).trim()) return kind === 'item' ? REMOVED : '';
    const r = pruneSentences(text, kind, (s) => bad(s, where), { editorial: true });
    if (r.emptied && kind !== 'paragraph') {
      // Viñeta, insight, día pico, atención o asunto que no se sostiene: sale entero.
      log.push({ action: 'item_removido', where, text, reasons: r.removed.flatMap((x) => x.reasons) });
      return kind === 'item' ? REMOVED : '';
    }
    for (const x of r.removed) log.push({ action: 'frase_removida', where, text: x.text, reasons: x.reasons });
    return r.text;
  });
  const keep = (xs: string[] | undefined) => (xs ?? []).filter((x) => x !== REMOVED);
  const final: Draft = { ...marked, highlights: keep(marked.highlights) };
  if (marked.insights) {
    final.insights = { negative: keep(marked.insights.negative), neutral: keep(marked.insights.neutral), positive: keep(marked.insights.positive) };
  }
  if (marked.comparison) final.comparison = keep(marked.comparison);
  if (marked.sections) {
    final.sections = Object.fromEntries(Object.entries(marked.sections).map(([k, s]) => [k, { narrative: s.narrative, points: keep(s.points) }]));
  }
  // Un día pico que no se sostiene sale de la lista; `issues` no se filtra: es posicional.
  if (marked.peaks) final.peaks = marked.peaks.filter((x) => stripTags(x).trim());

  if (!stripTags(final.paragraph).trim()) {
    // Orden: el candidato de quien llama (el párrafo del borrador previo o el
    // hecho del hilo principal del analista), el contexto del propio borrador
    // (sube a párrafo) y, si no hay nada, la oración mínima sin cifras.
    const candidate = (opts.paragraphFallback ?? '').trim();
    const context = (final.context ?? '').trim();
    let rep: string;
    if (candidate && !bad(candidate, 'párrafo').length) rep = candidate;
    else if (stripTags(context).trim()) { rep = context; final.context = ''; }
    else rep = deterministicParagraph(pkg, scope, { editorial: true });
    log.push({ action: 'parrafo_reemplazado', where: 'párrafo', text: final.paragraph, after: rep, reasons: [] });
    final.paragraph = rep;
  }

  const gross = (h: string) => countWords(h) > HEADLINE_HARD_MAX_WORDS || stripTags(h).trim().length > HEADLINE_HARD_MAX_CHARS;
  const hp = bad(final.headline, 'titular');
  if (!final.headline.trim() || hp.length || gross(final.headline)) {
    const reasons = hp.length ? hp : headlineLengthDefects(final.headline, ctx);
    const writer = (opts.headlineFallback ?? '').trim();
    const useWriter = !!writer && writer !== final.headline.trim() && !bad(writer, 'titular').length && !gross(writer);
    const after = useWriter ? writer : deterministicHeadline(pkg, scope, { editorial: true });
    log.push({ action: useWriter ? 'titular_revertido' : 'titular_reemplazado', where: 'titular', text: final.headline, after, reasons });
    final.headline = after;
  } else {
    const soft = headlineLengthDefects(final.headline, ctx);
    if (soft.length) log.push({ action: 'aviso', where: 'titular', text: final.headline, reasons: soft });
  }
  return { draft: final, log };
}
