/**
 * Esquemas del motor (spec, Anexo B), forzados por tool-use con input_schema,
 * y normalizadores: Bedrock no garantiza tipos dentro del esquema (ver
 * `coerceBulletList` en la constitución), así que todo lo que vuelve del
 * modelo pasa por aquí antes de usarse.
 */
import { coerceBulletList } from '../prompts/constitution';
import type { Draft, DraftSection, Findings, FindingItem, FindingOpenPoint, FindingThread, QaDefect, QaDefectType, ThreadKind } from './types';

const STR = { type: 'string' } as const;
const ARR = (items: object) => ({ type: 'array', items });

export const THREAD_KINDS: ThreadKind[] = [
  'noticia_del_dia',
  'reaccion_tardia_a_publicacion_anterior',
  'actividad_propia_de_la_agencia',
  'reaccion_a_hecho_externo',
  'otro',
];

export const QA_DEFECT_TYPES: QaDefectType[] = [
  'cifra', 'cuantificador', 'atribucion', 'fecha_o_dia', 'novedad_sin_base', 'contradiccion',
  'tono_dramatico', 'intencion_atribuida', 'sin_respaldo', 'publicacion_vieja_como_del_dia', 'otro',
];

/** Tipos del QA en los perfiles editoriales: los de siempre más la cifra en la prosa y la sugerencia fuera de sitio. */
export const QA_DEFECT_TYPES_EDITORIAL: QaDefectType[] = [
  'cifra', 'cuantificador', 'atribucion', 'fecha_o_dia', 'novedad_sin_base', 'contradiccion',
  'tono_dramatico', 'intencion_atribuida', 'sin_respaldo', 'publicacion_vieja_como_del_dia',
  'cifra_en_prosa', 'recomendacion', 'otro',
];

const FINDING_ITEM = {
  type: 'object',
  properties: { what: STR, evidence: ARR(STR), fact_ids: ARR(STR), who_said: STR, dates: STR },
  required: ['what', 'evidence'],
};

export const FINDINGS_SCHEMA = {
  type: 'object',
  properties: {
    threads: ARR({
      type: 'object',
      properties: {
        id: STR, what: STR, evidence: ARR(STR),
        kind: { type: 'string', enum: THREAD_KINDS },
        origin_day: STR, fact_ids: ARR(STR), who_said: STR,
      },
      required: ['id', 'what', 'evidence', 'kind'],
    }),
    week: {
      type: 'object',
      properties: { negative: ARR(FINDING_ITEM), neutral: ARR(FINDING_ITEM), positive: ARR(FINDING_ITEM) },
      required: ['negative', 'neutral', 'positive'],
    },
    tone_of_day: STR,
    cautions: ARR(STR),
  },
  required: ['threads', 'week'],
};

export const DEFECTS_SCHEMA = {
  type: 'object',
  properties: {
    defects: ARR({
      type: 'object',
      properties: { where: STR, quote: STR, type: { type: 'string', enum: QA_DEFECT_TYPES }, why: STR, fix: STR },
      required: ['where', 'quote', 'type', 'why', 'fix'],
    }),
  },
  required: ['defects'],
};

/**
 * Hallazgos del analista en los perfiles editoriales: los de siempre más
 * `open_points` (señalamientos, preguntas, plazos o decisiones pendientes que
 * constan en las muestras). `FINDINGS_SCHEMA` no se toca: es el de la web.
 */
export const FINDINGS_SCHEMA_EDITORIAL = {
  ...FINDINGS_SCHEMA,
  properties: {
    ...FINDINGS_SCHEMA.properties,
    open_points: ARR({
      type: 'object',
      properties: { what: STR, evidence: ARR(STR), who_said: STR, dates: STR },
      required: ['what', 'evidence'],
    }),
  },
};

/** Defectos del QA en los perfiles editoriales (mismos campos, dos tipos más). */
export const DEFECTS_SCHEMA_EDITORIAL = {
  type: 'object',
  properties: {
    defects: ARR({
      type: 'object',
      properties: { where: STR, quote: STR, type: { type: 'string', enum: QA_DEFECT_TYPES_EDITORIAL }, why: STR, fix: STR },
      required: ['where', 'quote', 'type', 'why', 'fix'],
    }),
  },
  required: ['defects'],
};

/** Veredicto del juez: solo evaluación (paridad, arnés), no producción. */
export const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    claims: ARR({
      type: 'object',
      properties: {
        section: STR, claim: STR,
        verdict: { type: 'string', enum: ['verdadera', 'verdadera_pero_enganosa', 'exagerada', 'falsa', 'sin_respaldo', 'mal_fechada'] },
        why: STR,
      },
      required: ['section', 'claim', 'verdict', 'why'],
    }),
    headline_drama_0_5: { type: 'integer' },
    old_post_presented_as_day_news: { type: 'boolean' },
    contradictions_between_blocks: ARR(STR),
    notes: STR,
  },
  required: ['claims', 'headline_drama_0_5', 'old_post_presented_as_day_news', 'contradictions_between_blocks'],
};

export interface DraftShape {
  insights: boolean;
  comparison: boolean;
  /** Secciones del scorecard (signal, emerging, crisis). */
  sections?: string[];
  /**
   * Correos «Primera plana» (`daily` y `weekly`): el borrador gana bajada,
   * contexto, atención, asuntos y días pico, y la prosa no lleva cifras. Sin
   * esta bandera el perfil se comporta exactamente como antes (la web).
   */
  editorial?: boolean;
}

/** Topes de los bloques editoriales que son listas. */
export const EDITORIAL_MAX_ISSUES = 3;
export const EDITORIAL_MAX_PEAKS = 3;

/** Esquema de los hallazgos del analista según el perfil. */
export function findingsSchema(shape?: Pick<DraftShape, 'editorial'> | null): Record<string, unknown> {
  return shape?.editorial ? FINDINGS_SCHEMA_EDITORIAL : FINDINGS_SCHEMA;
}

/** Esquema de los defectos del QA según el perfil. */
export function defectsSchema(shape?: Pick<DraftShape, 'editorial'> | null): Record<string, unknown> {
  return shape?.editorial ? DEFECTS_SCHEMA_EDITORIAL : DEFECTS_SCHEMA;
}

const DESC = (description: string) => ({ type: 'string', description });

/**
 * Esquema del borrador editorial, en el orden en que se lee el correo. Cada
 * campo lleva su descripción: el modelo la ve junto al esquema y es el
 * recordatorio más cercano de qué va en cada bloque.
 */
function editorialDraftSchema(shape: DraftShape): Record<string, unknown> {
  const lead = 'Cada ítem abre con su titular entre <strong>…</strong> (4 a 9 palabras, sujeto y verbo literal, sin punto final) y sigue con 1 o 2 oraciones.';
  const properties: Record<string, unknown> = {
    headline: DESC('Titular: sujeto y verbo literal; máximo 16 palabras y 100 caracteres; sin cifras ni marcadores.'),
    deck: DESC('Bajada: 1 o 2 oraciones (máximo 40 palabras) con el segundo y el tercer hecho. No repite el titular. Sin cifras ni marcadores.'),
    paragraph: DESC('Hecho principal en 2 o 3 oraciones: qué pasó, dónde y quién lo informó. Sin conteos ni marcadores.'),
    context: DESC('Contexto: 1 o 2 oraciones con lo que venía de antes, con su día. Cadena vacía si las muestras no lo dan.'),
    highlights: { type: 'array', items: STR, description: `Hechos distintos del principal. ${lead}` },
  };
  const required = ['headline', 'deck', 'paragraph', 'context', 'highlights'];
  if (shape.insights) {
    properties.insights = {
      type: 'object',
      description: 'Lo que se dijo en el periodo, por tono: quién dijo qué y qué día. Un tono sin nada que contar va con lista vacía. Sin cifras.',
      properties: { negative: ARR(STR), neutral: ARR(STR), positive: ARR(STR) },
      required: ['negative', 'neutral', 'positive'],
    };
    required.push('insights');
  }
  if (shape.comparison) {
    properties.comparison = { type: 'array', items: STR, description: `Qué cambió frente a la semana anterior: temas o voces que aparecieron o dejaron de aparecer. ${lead} Como máximo UN marcador {{id}} por ítem.` };
    required.push('comparison');
  }
  properties.attention = DESC('Atención prioritaria sugerida: 1 o 2 oraciones (máximo 35 palabras) que empiezan con infinitivo y nombran un punto pendiente de open_points. Cadena vacía si no hay ninguno.');
  properties.issues = { type: 'array', items: STR, description: 'Una línea por asunto abierto, EN EL MISMO ORDEN de la lista de asuntos: «Tema: punto que sigue abierto». Cadena vacía en el lugar del asunto del que no hay nada que decir. Lista vacía si no hay asuntos.' };
  properties.peaks = { type: 'array', items: STR, description: 'Hasta 3 líneas, una por día pico: «Martes 1: qué pasó ese día». Solo los días de la lista DÍAS PICO cuyas muestras lo muestran.' };
  required.push('attention', 'issues', 'peaks');
  return { type: 'object', properties, required };
}

/** Esquema del borrador según el perfil (el semanal añade comparison[], el scorecard sections). */
export function draftSchema(shape: DraftShape): Record<string, unknown> {
  if (shape.editorial) return editorialDraftSchema(shape);
  const properties: Record<string, unknown> = { headline: STR, paragraph: STR, highlights: ARR(STR) };
  const required = ['headline', 'paragraph', 'highlights'];
  if (shape.insights) {
    properties.insights = {
      type: 'object',
      properties: { negative: ARR(STR), neutral: ARR(STR), positive: ARR(STR) },
      required: ['negative', 'neutral', 'positive'],
    };
    required.push('insights');
  }
  if (shape.comparison) { properties.comparison = ARR(STR); required.push('comparison'); }
  if (shape.sections?.length) {
    properties.sections = {
      type: 'object',
      properties: Object.fromEntries(shape.sections.map((k) => [k, {
        type: 'object', properties: { narrative: STR, points: ARR(STR) }, required: ['narrative', 'points'],
      }])),
      required: shape.sections,
    };
    required.push('sections');
  }
  return { type: 'object', properties, required };
}

// ------------------------------------------------------------------ normalizadores

const asStr = (x: unknown): string => (typeof x === 'string' ? x : x === null || x === undefined ? '' : String(x));
const asList = (x: unknown, max = 12): string[] => coerceBulletList(x, max);

/** Bedrock a veces devuelve un objeto anidado como string JSON. */
function asObj(x: unknown): Record<string, unknown> {
  if (x && typeof x === 'object' && !Array.isArray(x)) return x as Record<string, unknown>;
  if (typeof x === 'string' && x.trim().startsWith('{')) {
    try { const o = JSON.parse(x); if (o && typeof o === 'object') return o; } catch { /* cae al vacío */ }
  }
  return {};
}

/**
 * Lista POSICIONAL (los asuntos): conserva los huecos. Un ítem vacío, nulo o
 * que no es texto queda como '' en su sitio; `coerceBulletList` los quitaría y
 * correría los demás un lugar.
 */
function asSlotList(x: unknown, max: number): string[] {
  let v = x;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('[')) { try { v = JSON.parse(t); } catch { v = [t]; } } else v = t ? [t] : [];
  }
  return Array.isArray(v) ? v.slice(0, max).map((s) => (typeof s === 'string' ? s.trim() : '')) : [];
}

function asObjList(x: unknown): Record<string, unknown>[] {
  let v = x;
  if (typeof v === 'string' && v.trim().startsWith('[')) { try { v = JSON.parse(v); } catch { v = []; } }
  return Array.isArray(v) ? v.filter((o) => o && typeof o === 'object').map((o) => o as Record<string, unknown>) : [];
}

export function normalizeDraft(raw: unknown, shape: DraftShape): Draft {
  const o = asObj(raw);
  if (typeof o.headline !== 'string' || typeof o.paragraph !== 'string') {
    throw new Error('borrador sin headline o paragraph');
  }
  const d: Draft = { headline: o.headline.trim(), paragraph: o.paragraph.trim(), highlights: asList(o.highlights, 6) };
  if (shape.insights) {
    const ins = asObj(o.insights);
    d.insights = { negative: asList(ins.negative, 3), neutral: asList(ins.neutral, 3), positive: asList(ins.positive, 3) };
  }
  if (shape.comparison) d.comparison = asList(o.comparison, 6);
  if (shape.sections?.length) {
    const sec = asObj(o.sections);
    d.sections = Object.fromEntries(shape.sections.map((k): [string, DraftSection] => {
      const s = asObj(sec[k]);
      return [k, { narrative: asStr(s.narrative).trim(), points: asList(s.points, 4) }];
    }));
  }
  if (shape.editorial) {
    // Tolerante: un bloque que falta queda vacío (el correo lo omite).
    d.deck = asStr(o.deck).trim();
    d.context = asStr(o.context).trim();
    d.attention = asStr(o.attention).trim();
    d.issues = asSlotList(o.issues, EDITORIAL_MAX_ISSUES);
    d.peaks = asList(o.peaks, EDITORIAL_MAX_PEAKS);
  }
  return d;
}

export function normalizeFindings(raw: unknown, shape?: Pick<DraftShape, 'editorial'> | null): Findings {
  const o = asObj(raw);
  const threads: FindingThread[] = asObjList(o.threads).map((t, i) => ({
    id: asStr(t.id) || `t${i + 1}`,
    what: asStr(t.what),
    evidence: asList(t.evidence, 40),
    kind: (THREAD_KINDS as string[]).includes(asStr(t.kind)) ? (t.kind as ThreadKind) : 'otro',
    origin_day: t.origin_day ? asStr(t.origin_day) : undefined,
    fact_ids: t.fact_ids ? asList(t.fact_ids, 40) : undefined,
    who_said: t.who_said ? asStr(t.who_said) : undefined,
  }));
  const wk = asObj(o.week);
  const items = (x: unknown): FindingItem[] => asObjList(x).map((it) => ({
    what: asStr(it.what),
    evidence: asList(it.evidence, 40),
    fact_ids: it.fact_ids ? asList(it.fact_ids, 40) : undefined,
    who_said: it.who_said ? asStr(it.who_said) : undefined,
    dates: it.dates ? asStr(it.dates) : undefined,
  }));
  const out: Findings = {
    threads,
    week: { negative: items(wk.negative), neutral: items(wk.neutral), positive: items(wk.positive) },
    tone_of_day: o.tone_of_day ? asStr(o.tone_of_day) : undefined,
    cautions: o.cautions ? asList(o.cautions, 20) : undefined,
  };
  if (shape?.editorial) {
    // Siempre presente en los perfiles editoriales: lista vacía si el analista no lo trae.
    out.open_points = asObjList(o.open_points)
      .map((p): FindingOpenPoint => ({
        what: asStr(p.what).trim(),
        evidence: asList(p.evidence, 40),
        who_said: p.who_said ? asStr(p.who_said) : undefined,
        dates: p.dates ? asStr(p.dates) : undefined,
      }))
      .filter((p) => p.what)
      .slice(0, 8);
  }
  return out;
}

/**
 * «No requiere cambio.», «Sin defecto.»: el QA a veces anota un bloque para
 * decir que lo revisó y está bien. No es un defecto, y dejarlo en la lista
 * hace correr al corrector sin nada que corregir (Gobernadora, 6-dic-2026: 4
 * de 10 entradas).
 */
const NOT_A_DEFECT_RE = /^\s*(?:no\s+(?:requiere|necesita|amerita)\s+(?:ning[uú]n\s+)?(?:cambio|correcci[oó]n|ajuste)|sin\s+(?:defecto|cambio)s?|ning[uú]n\s+cambio|no\s+hay\s+defecto)/iu;

export function normalizeDefects(raw: unknown, types: readonly QaDefectType[] = QA_DEFECT_TYPES, opts: { dropNonDefects?: boolean } = {}): QaDefect[] {
  const o = asObj(raw);
  const list = asObjList(o.defects).map((d) => ({
    where: asStr(d.where),
    quote: asStr(d.quote),
    type: (types as readonly string[]).includes(asStr(d.type)) ? (d.type as QaDefectType) : 'otro',
    why: asStr(d.why),
    fix: asStr(d.fix),
  }));
  return opts.dropNonDefects ? list.filter((d) => !NOT_A_DEFECT_RE.test(d.fix)) : list;
}
