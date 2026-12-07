/**
 * Correos «Primera plana» (motor 2.0.0): modo editorial de los perfiles
 * `daily` y `weekly`. Campos nuevos del borrador, recorridos, reglas de
 * integridad (asuntos posicionales, atención todo o nada, viñetas con
 * titular), detector `cifra_en_prosa`, nivel sin cifras y reemplazos sin
 * conteos. Los perfiles de la web se fijan en `frozen-profiles.test.ts`.
 * Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/composer/editorial.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLeadStrong } from '../email/editorial';
import type { OpenIssuesResult } from '../narratives/open-issues';
import { buildSustainedLevel } from '../narratives/sustained-level';
import { enforceBodyClaims } from './body-check';
import { compose } from './compose';
import { buildPromptContext } from './context';
import {
  alignIssueTitles, composedIssueNames, editorialDefects, editorialIssues, enforceEditorial, fitIssueSlots, peakDays, sharedWithOpenPoint,
  type EditorialCheckContext,
} from './editorial';
import { buildFactPackage } from './facts';
import { directionLevelDefects, enforceLevelRules, interpretationContext } from './interpretation';
import { buildLintContext, codeLint, draftText, fillDraft, hardDefects, isEditorialDraft, lintDraft, listDraftUnits, mapDraft } from './lint';
import { COMPOSER_PROFILES } from './profiles';
import { buildTeamRules, COMPOSER_PROMPT_VERSION, COMPOSER_TEAM_RULES, COMPOSER_TEAM_RULES_EDITORIAL, COMPOSER_VERSION } from './prompts';
import { findProseFigures } from './prose-figures';
import { dependsOnPreviousSentence, deterministicHeadline, deterministicParagraph, pruneSentences, safetyNet, splitLead } from './safety-net';
import { annotateSamples } from './samples';
import { DEFECTS_SCHEMA, defectsSchema, draftSchema, FINDINGS_SCHEMA, findingsSchema, normalizeDefects, normalizeDraft, normalizeFindings } from './schemas';
import { FIXTURE_CONTEXT, FIXTURE_RAW, fixtureInput } from './test-fixtures';
import type { CodeDefect, ComposerInput, ComposerLlm, ComposerLlmRequest, Draft } from './types';
import { applyVerifierFindings, verifierBlocks, type VerifierFinding } from './verifier';

// ------------------------------------------------------------------ datos de prueba

const issue = (name: string, lead: string | null = null) => ({
  id: name, name, lead: lead ? { id: 'l', name: lead, week: 5 } : null, narrativeIds: ['n'],
  week: 22, prevWeek: 9, negWeek: 12, posWeek: 2, negPct: 55,
  openSince: '2026-10-20', firstEverDay: '2026-10-20', daysOpen: 13, reopened: false, lastDay: '2026-11-01',
  stage: 'rising', voice: null, voices: 6, score: 34,
});
const ISSUE_NAMES = ['Reforma de permisos DDEC', 'Inversión Johnson Añasco', 'Programa Artesanía balance'];
const OPEN_ISSUES = {
  agency: { slug: 'ddecpr', name: 'DDEC', short: 'DDEC', article: 'el' },
  asOf: '2026-11-01',
  windows: { week: { from: '2026-10-26', to: '2026-11-01' }, prevWeek: { from: '2026-10-19', to: '2026-10-25' } },
  issues: ISSUE_NAMES.map((n) => issue(n)),
  openCount: 3,
  coverage: { weekTotal: 699, inIssues: 66, pct: 9 },
  thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
} as unknown as OpenIssuesResult;

/** Nivel sostenido: 65 % de negativas a 14 y a 28 días. */
const SUSTAINED = buildSustainedLevel(Array.from({ length: 28 }, (_, k) => ({
  date: new Date(Date.parse('2026-11-01T00:00:00Z') - k * 86_400_000).toISOString().slice(0, 10), negative: 13, neutral: 6, positive: 1,
})), '2026-11-01');

/** El fixture de siempre más una nota con cifras QUE SON EL HECHO, tres asuntos abiertos y, si se pide, nivel sostenido. */
function editorialInput(over: Partial<ComposerInput> = {}): ComposerInput {
  const base = fixtureInput();
  const raw = {
    ...FIXTURE_RAW,
    today: [...FIXTURE_RAW.today, {
      id: 'n2', createdAt: '2026-11-01T12:00:00.000Z',
      text: 'La gobernadora firmó 13 medidas y la Ley 239-2026 en siete alcaldías; el contrato es de $2.5 millones, la factura subirá 30% y unos 4,000 manifestantes marcharon a las 8:30. La senadora pidió al DDEC el informe de la reforma de permisos.',
      sentiment: 'neutral', topic: 'Legislación', author: 'El Vocero', source: 'El Vocero', url: 'https://elvocero.com/n', pageType: 'news',
    }],
  };
  return { ...base, samples: annotateSamples(raw, FIXTURE_CONTEXT), openIssues: OPEN_ISSUES, ...over };
}

const OPEN_POINT = 'La senadora pidió al DDEC el informe de la reforma de permisos antes del viernes 30.';

function ctxOf(input: ComposerInput = editorialInput(), openPoints: string[] = [OPEN_POINT]) {
  const pkg = buildFactPackage(input);
  const lint = buildLintContext(pkg, input.samples, [], { editorial: true });
  const ed: EditorialCheckContext = { pkg, lint, issues: editorialIssues(input.openIssues), openPoints };
  return { pkg, lint, ed, input };
}

/** Borrador editorial limpio (lo que debería escribir el redactor). */
function cleanDraft(over: Partial<Draft> = {}): Draft {
  return {
    headline: 'La gobernadora firmó trece medidas y el Senado pidió el informe de permisos',
    deck: 'El Vocero informó que el contrato es de $2.5 millones. Usuarios preguntaron por la panadería del lunes 26.',
    paragraph: 'La gobernadora firmó 13 medidas el domingo, informó El Vocero. La Ley 239-2026 entra en vigor en 2028.',
    context: 'El miércoles 28, un abogado advirtió en Radio Isla que la reforma de permisos tiene lagunas.',
    highlights: [
      '<strong>Usuarios preguntaron por la panadería</strong> Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas. El DDEC la destacó el lunes 26.',
      '<strong>Unos 4,000 manifestantes marcharon</strong> La marcha salió a las 8:30, informó El Vocero.',
    ],
    insights: {
      negative: ['Un abogado advirtió el miércoles 28 en Radio Isla que la reforma de permisos tiene lagunas.'],
      neutral: ['Usuarios en Facebook preguntaron el domingo por la panadería del Mes de la Manufactura.'],
      positive: [],
    },
    attention: 'Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC.',
    issues: [
      'Reforma de permisos: el informe que pidió la senadora',
      'Inversión de Johnson: fecha de inicio de la expansión',
      'Programa de Artesanía: calendario de las próximas jornadas',
    ],
    peaks: ['Martes 27: el DDEC publica el balance del programa.', 'Miércoles 28: un abogado advierte lagunas en la reforma de permisos.'],
    ...over,
  };
}

const types = (ds: CodeDefect[]) => ds.map((d) => `${d.where}:${d.type}:${d.severity}`);
const finding = (block: string, quote: string): VerifierFinding => ({ block, quote, type: 'atribucion', why: 'no lo dice la mención', evidence: '…' });

// ------------------------------------------------------------------ esquema y normalización

test('esquema: los correos ganan los bloques editoriales, en el orden en que se leen; la web no cambia', () => {
  const daily = draftSchema(COMPOSER_PROFILES.daily.shape) as { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual(Object.keys(daily.properties), ['headline', 'deck', 'paragraph', 'context', 'highlights', 'insights', 'attention', 'issues', 'peaks']);
  assert.deepEqual(daily.required, ['headline', 'deck', 'paragraph', 'context', 'highlights', 'insights', 'attention', 'issues', 'peaks']);
  const weekly = draftSchema(COMPOSER_PROFILES.weekly.shape) as { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual(Object.keys(weekly.properties), ['headline', 'deck', 'paragraph', 'context', 'highlights', 'insights', 'comparison', 'attention', 'issues', 'peaks']);
  // Solo los dos perfiles de correo son editoriales.
  assert.deepEqual(Object.values(COMPOSER_PROFILES).filter((p) => p.shape.editorial).map((p) => p.id), ['daily', 'weekly']);
  // El esquema de un perfil de la web es, literalmente, el de antes.
  const STR = { type: 'string' };
  const LIST = { type: 'array', items: STR };
  assert.deepEqual(draftSchema(COMPOSER_PROFILES.overview.shape), {
    type: 'object',
    properties: {
      headline: STR, paragraph: STR, highlights: LIST,
      insights: { type: 'object', properties: { negative: LIST, neutral: LIST, positive: LIST }, required: ['negative', 'neutral', 'positive'] },
    },
    required: ['headline', 'paragraph', 'highlights', 'insights'],
  });
  assert.deepEqual(draftSchema(COMPOSER_PROFILES.light.shape), { type: 'object', properties: { headline: STR, paragraph: STR, highlights: LIST }, required: ['headline', 'paragraph', 'highlights'] });
});

test('normalizeDraft: tolerante con lo que falta, con topes, y los asuntos conservan su lugar', () => {
  const shape = COMPOSER_PROFILES.daily.shape;
  const bare = normalizeDraft({ headline: 'T', paragraph: 'P', highlights: [] }, shape);
  assert.deepEqual([bare.deck, bare.context, bare.attention, bare.issues, bare.peaks], ['', '', '', [], []]);
  assert.equal(isEditorialDraft(bare), true);

  const d = normalizeDraft({
    headline: 'T', paragraph: 'P', highlights: [], deck: '  Bajada. ', context: null, attention: 7,
    issues: ['A: uno', '', null, 'D: cuatro', 'E: cinco'],
    peaks: ['Lunes 26: a', '', 'Martes 27: b', 'Miércoles 28: c', 'Jueves 29: d'],
  }, shape);
  assert.equal(d.deck, 'Bajada.');
  assert.equal(d.context, '');
  assert.equal(d.attention, '7');
  // Posicional: el hueco y el nulo se quedan en su sitio; tope de 3.
  assert.deepEqual(d.issues, ['A: uno', '', '']);
  // Los días pico son una lista normal: sin vacíos, tope de 3.
  assert.deepEqual(d.peaks, ['Lunes 26: a', 'Martes 27: b', 'Miércoles 28: c']);
  // Bedrock a veces devuelve la lista como texto JSON.
  assert.deepEqual(normalizeDraft({ headline: 'T', paragraph: 'P', highlights: [], issues: '["A: uno", "", "C: tres"]' }, shape).issues, ['A: uno', '', 'C: tres']);

  // Un perfil de la web no gana campos.
  const web = normalizeDraft({ headline: 'T', paragraph: 'P', highlights: [], deck: 'x', issues: ['a'] }, COMPOSER_PROFILES.overview.shape);
  assert.deepEqual(Object.keys(web).sort(), ['headline', 'highlights', 'insights', 'paragraph']);
  assert.equal(isEditorialDraft(web), false);
});

test('analista y QA: open_points y los tipos nuevos solo en los perfiles editoriales', () => {
  assert.equal(findingsSchema(COMPOSER_PROFILES.overview.shape), FINDINGS_SCHEMA);
  assert.equal('open_points' in FINDINGS_SCHEMA.properties, false);
  const ed = findingsSchema(COMPOSER_PROFILES.daily.shape) as { properties: Record<string, unknown>; required: string[] };
  assert.ok(ed.properties.open_points);
  assert.deepEqual(ed.required, ['threads', 'week']); // opcional

  const raw = { threads: [], week: { negative: [], neutral: [], positive: [] } };
  assert.deepEqual(normalizeFindings(raw, { editorial: true }).open_points, []);
  assert.equal('open_points' in normalizeFindings({ ...raw, open_points: [{ what: 'x', evidence: [] }] }), false);
  const f = normalizeFindings({ ...raw, open_points: [{ what: ' La senadora pidió el informe. ', evidence: ['N1'], who_said: 'El Vocero', dates: 'domingo 1' }, { evidence: ['N2'] }, 'basura'] }, { editorial: true });
  assert.deepEqual(f.open_points, [{ what: 'La senadora pidió el informe.', evidence: ['N1'], who_said: 'El Vocero', dates: 'domingo 1' }]);

  assert.equal(defectsSchema(COMPOSER_PROFILES.scorecard.shape), DEFECTS_SCHEMA);
  const enumOf = (s: unknown) => (s as { properties: { defects: { items: { properties: { type: { enum: string[] } } } } } }).properties.defects.items.properties.type.enum;
  assert.equal(enumOf(DEFECTS_SCHEMA).includes('cifra_en_prosa'), false);
  assert.ok(enumOf(defectsSchema({ editorial: true })).includes('cifra_en_prosa'));
  assert.ok(enumOf(defectsSchema({ editorial: true })).includes('recomendacion'));
  // «No requiere cambio» no es un defecto: en los perfiles editoriales no hace correr al corrector.
  const qa = { defects: [{ where: 'párrafo', quote: 'x', type: 'cifra_en_prosa', why: 'y', fix: 'Quitar la cifra.' }, { where: 'viñeta 1', quote: 'x', type: 'otro', why: 'y', fix: 'No requiere cambio.' }] };
  assert.deepEqual(normalizeDefects(qa).map((d) => d.type), ['otro', 'otro']); // la web: como siempre
  assert.deepEqual(normalizeDefects(qa, ['cifra_en_prosa', 'otro'], { dropNonDefects: true }).map((d) => d.type), ['cifra_en_prosa']);
});

// ------------------------------------------------------------------ recorridos

test('recorridos: mapDraft, listDraftUnits, draftText, fillDraft y los bloques del verificador cubren los campos nuevos', () => {
  const d = cleanDraft();
  assert.deepEqual(listDraftUnits(d).map((u) => `${u.where}|${u.kind}`), [
    'titular|headline', 'bajada|paragraph', 'párrafo|paragraph', 'contexto|paragraph',
    'viñeta 1|item', 'viñeta 2|item', 'insight negative 1|item', 'insight neutral 1|item',
    'atención|atomic', 'asunto 1|slot', 'asunto 2|slot', 'asunto 3|slot', 'día pico 1|atomic', 'día pico 2|atomic',
  ]);
  // Todos los textos pasan por la función y la forma se conserva.
  const upper = mapDraft(d, (t) => t.toUpperCase());
  assert.equal(listDraftUnits(upper).every((u) => u.text === u.text.toUpperCase()), true);
  assert.deepEqual(Object.keys(upper).sort(), Object.keys(d).sort());
  assert.equal(upper.issues?.length, 3);

  // Un borrador de la web se recorre como siempre.
  const web: Draft = { headline: 'T', paragraph: 'P', highlights: ['a'], insights: { negative: ['n'], neutral: [], positive: [] } };
  assert.deepEqual(listDraftUnits(web).map((u) => u.where), ['titular', 'párrafo', 'viñeta 1', 'insight negative 1']);
  assert.equal(draftText(web), 'TITULAR: T\n\nPÁRRAFO: P\n\nVIÑETAS:\n- a\n\nINSIGHTS:\n[negative] n');

  const text = draftText({ ...d, context: '', issues: ['Reforma de permisos: el informe', '', ''] });
  for (const label of ['BAJADA: El Vocero', 'CONTEXTO: (vacío)', 'ATENCIÓN (atención prioritaria sugerida): Tener a mano', '1. Reforma de permisos: el informe', '2. (vacío)', 'DÍAS PICO:\n- Martes 27']) {
    assert.ok(text.includes(label), label);
  }

  // Relleno de marcadores en los bloques nuevos (y el inválido se reporta con su rótulo).
  const { pkg } = ctxOf();
  const f = fillDraft({ ...d, deck: 'Hubo {{day_total}}.', context: 'Quedan {{nope}}.', attention: 'Tener {{week_total}}.', issues: ['A: {{day_neg}}', '', ''], peaks: ['Martes 27: {{peak_total}}'] }, pkg.facts);
  assert.deepEqual([f.filled.deck, f.filled.context, f.filled.attention, f.filled.issues, f.filled.peaks], ['Hubo 64.', 'Quedan .', 'Tener 699.', ['A: 4', '', ''], ['Martes 27: 167']]);
  assert.deepEqual(f.problems.map((p) => `${p.where}:${p.type}`), ['contexto:marcador_invalido']);

  // El verificador ve los bloques no vacíos en el orden de lectura; la viñeta, con su titular como oración aparte.
  const blocks = verifierBlocks(d);
  assert.deepEqual(blocks.map((b) => b.where), ['titular', 'bajada', 'párrafo', 'contexto', 'viñeta 1', 'viñeta 2', 'insight negative 1', 'insight neutral 1', 'atención', 'asunto 1', 'asunto 2', 'asunto 3', 'día pico 1', 'día pico 2']);
  assert.equal(blocks[4].text, 'Usuarios preguntaron por la panadería. Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas. El DDEC la destacó el lunes 26.');
});

// ------------------------------------------------------------------ cifra_en_prosa

test('cifra_en_prosa: marca conteos, porcentajes, volumen, posición del día, comparaciones y variaciones', () => {
  for (const t of [
    'Fue el día de menor volumen de la semana, con 32 menciones frente a 144 del jueves.',
    'La semana cerró con 642 menciones, 37 % más que la anterior.',
    'A 14 días el 18 % de las menciones totales es negativo y a 28 días el 23 %.',
    'El tema sumó cuatro negativas.',
    'Cientos de menciones citaron el fallo.',
    'El viernes fue el día con más menciones.',
    'El martes fue el día más activo de la semana.',
    'El jueves fue el día pico.',
    'El anuncio tuvo más menciones que el fallo.',
    'El caso generó el doble de menciones.',
    'La mayor parte de las menciones vino de Facebook.',
    'Las menciones bajaron el fin de semana.',
    'Subió la negatividad tras el anuncio.',
    'Hubo una caída del volumen el sábado.',
    'Las críticas aumentaron tras la vista.',
    'El 37 por ciento fue negativo.',
    'Hubo {{day_total}} menciones.',
    'El anuncio generó la mayor actividad de la semana.',
    'Es la única reacción negativa del domingo.',
    'La única mención del día vino de El Vocero.',
    'Un comentario negativo fue la única crítica del domingo.',
  ]) assert.ok(findProseFigures(t).length > 0, t);
});

test('cifra_en_prosa: NO marca la cifra que es el hecho, ni fechas ni horas', () => {
  for (const t of [
    'La gobernadora firmó 13 medidas el viernes 4.',
    'Siete alcaldías pidieron la salida de LUMA.',
    'Más de 30 organizaciones firmaron la carta.',
    'La Ley 239-2026 entra en vigor en 2028.',
    'Unos 4,000 manifestantes marcharon al Capitolio a las 8:30 de la mañana.',
    'El contrato es de 2.5 millones de dólares.',
    'El gobierno aumentó el salario mínimo y las críticas vinieron de los comerciantes.',
    'La senadora aumentó sus críticas al contrato.',
    'La actividad económica creció, según la Junta de Planificación.',
    'El volumen de ventas de la empresa subió, dijo el secretario.',
    'La gobernadora dijo: «bajamos la criminalidad un 12 %».',
    'El Senado aprobó la medida con una baja participación.',
    'Una mención de El Nuevo Día citó al secretario.',
    'El único alcalde que confirmó su ausencia fue el de Camuy.',
    'La mayor inversión del año fue la de Johnson & Johnson.',
  ]) assert.deepEqual(findProseFigures(t), [], t);
  // Un porcentaje que consta en las muestras es del hecho, no de las menciones.
  assert.deepEqual(findProseFigures('La factura subirá 30 %.', { samplePercents: new Set(['30']) }), []);
  assert.deepEqual(findProseFigures('La factura subirá 30 %.'), ['30 %']);
});

test('lint editorial: la prosa solo escribe números que constan en las muestras; la comparación admite los de los hechos', () => {
  const { lint, pkg, input } = ctxOf();
  const t = (text: string, where = 'párrafo') => codeLint(text, where, lint).map((d) => `${d.type}:${d.quote}`);
  // Cifras del hecho, tal como están en la muestra; fechas y horas.
  assert.deepEqual(t('La gobernadora firmó 13 medidas y la Ley 239-2026 el domingo 1 de noviembre de 2026.'), []);
  assert.deepEqual(t('El contrato es de $2.5 millones y unos 4,000 manifestantes marcharon a las 8:30.'), []);
  assert.deepEqual(t('La factura subirá 30 %, informó El Vocero.'), []);
  // Un número que no está en ninguna muestra.
  assert.deepEqual(t('Al menos 41 usuarios preguntaron.'), ['cifra_sin_fuente:41']);
  // Un conteo de menciones presentado como cantidad del hecho: el 64 es el total del día, no está en las muestras.
  assert.equal(pkg.facts.day_total.value, 64);
  assert.deepEqual(t('Las 64 personas que comentaron pidieron la dirección.'), ['cifra_sin_fuente:64']);
  assert.deepEqual(t('El domingo hubo 64 menciones.'), ['cifra_en_prosa:64 menciones', 'cifra_sin_fuente:64']);
  assert.deepEqual(t('El 18 % fue negativo.'), ['cifra_en_prosa:18 %', 'cifra_sin_fuente:18']);
  // La comparación del semanal sí puede llevar una cifra de los hechos.
  assert.deepEqual(t('El tema sumó 64 menciones.', 'comparación 1'), []);
  // Sin la bandera, el lint es el de siempre: los hechos valen en cualquier bloque y no existe cifra_en_prosa.
  const legacy = buildLintContext(pkg, input.samples);
  assert.deepEqual(codeLint('El domingo hubo 64 menciones.', 'párrafo', legacy), []);
  assert.deepEqual(codeLint('El contrato es de $2.5 millones.', 'párrafo', legacy).map((d) => d.type), ['cifra_sin_fuente']);
});

test('marcadores: ninguno fuera de la comparación; en la comparación, una cifra por ítem', () => {
  const { ed } = ctxOf();
  const raw = cleanDraft({
    deck: 'Hubo {{day_total}} menciones. Usuarios preguntaron por la panadería.',
    highlights: ['<strong>Usuarios preguntaron por la panadería</strong> Fue el día de menor volumen. El DDEC la destacó el lunes 26.'],
    comparison: [
      '<strong>La reforma de permisos entró a la conversación</strong> El tema sumó {{topic_1}} menciones esta semana.',
      '<strong>Las menciones cambiaron de semana</strong> Pasaron de {{prev_week_total}} a {{week_total}}.',
      '<strong>La manufactura siguió en la conversación</strong> Tuvo {{topic_1}} menciones, 37 % del total.',
    ],
  });
  assert.deepEqual(types(hardDefects(editorialDefects(raw, ed))), [
    'bajada:cifra_en_prosa:hard', 'viñeta 1:cifra_en_prosa:hard', 'viñeta 1:cifra_en_prosa:hard', 'comparación 2:cifra_en_prosa:hard', 'comparación 3:cifra_en_prosa:hard',
  ]);
  const r = enforceEditorial(raw, ed);
  assert.equal(r.draft.deck, 'Usuarios preguntaron por la panadería.');
  assert.equal(r.draft.highlights[0], '<strong>Usuarios preguntaron por la panadería</strong> El DDEC la destacó el lunes 26.');
  // Ítem 1: su único marcador se queda. Ítems 2 y 3: la oración con la segunda cifra era todo el cuerpo → sale el ítem.
  assert.deepEqual(r.draft.comparison, ['<strong>La reforma de permisos entró a la conversación</strong> El tema sumó {{topic_1}} menciones esta semana.', '', '']);
  assert.deepEqual(hardDefects(editorialDefects(r.draft, ed)), []);
  assert.ok(r.log.every((l) => l.reasons.every((x) => x.type === 'cifra_en_prosa')));

  // Un marcador colgado al final del ítem, sin oración (Gobernadora, semanal del 6-dic-2026:
  // «…creciera frente a la semana previa. 509 %»): se quita ese resto y el ítem queda.
  const dangling = cleanDraft({ comparison: ['<strong>La convención del PNP activó el tema partidista</strong> La reaparición de Rosselló explica el cambio frente a la semana previa. {{topic_1}}'] });
  assert.deepEqual(types(hardDefects(editorialDefects(dangling, ed))), ['comparación 1:cifra_en_prosa:hard']);
  assert.deepEqual(enforceEditorial(dangling, ed).draft.comparison, ['<strong>La convención del PNP activó el tema partidista</strong> La reaparición de Rosselló explica el cambio frente a la semana previa.']);
});

// ------------------------------------------------------------------ integridad: asuntos posicionales

test('issues es posicional: ninguna etapa borra ni reordena; lo que no se sostiene queda en ""', () => {
  const { ed, lint, pkg } = ctxOf();
  // Ajuste al número de asuntos abiertos: rellena o recorta, sin mover.
  assert.deepEqual(fitIssueSlots(cleanDraft({ issues: ['A: uno'] }), 3).issues, ['A: uno', '', '']);
  assert.deepEqual(fitIssueSlots(cleanDraft({ issues: ['A: uno', 'B: dos', 'C: tres'] }), 2).issues, ['A: uno', 'B: dos']);
  assert.deepEqual(fitIssueSlots(cleanDraft({ issues: ['A: uno'] }), 0).issues, []);

  // Reglas editoriales: cifra, otra forma, «sin punto pendiente», hablar de la cobertura o de otro asunto.
  const bad = (line: string) => enforceEditorial(cleanDraft({ issues: ['Reforma de permisos: el informe que pidió la senadora', line, 'Programa de Artesanía: calendario de las próximas jornadas'] }), ed).draft.issues;
  for (const line of [
    'Inversión de Johnson: sumó 22 menciones en la semana',
    'La inversión de Johnson sigue pendiente de fecha',
    'Inversión de Johnson: sin punto pendiente tras el anuncio',
    'Inversión de Johnson: la cobertura del anuncio sigue activa',
    'Programa de Artesanía: calendario de jornadas', // es el asunto 3, no el 2
    'Inversión de Johnson: la fecha de inicio de la expansión de la planta de Añasco que anunció la gobernadora el martes pasado',
  ]) {
    assert.deepEqual(bad(line), ['Reforma de permisos: el informe que pidió la senadora', '', 'Programa de Artesanía: calendario de las próximas jornadas'], line);
  }
  // Una línea buena no cambia.
  assert.deepEqual(enforceEditorial(cleanDraft(), ed).draft.issues, cleanDraft().issues);
  // Un tema que no deja reconocer el asunto es un aviso para el corrector: no se borra.
  const vague = cleanDraft({ issues: ['Permisos: el informe pendiente', 'Planta farmacéutica: fecha de inicio de la obra', ''] });
  assert.deepEqual(types(editorialDefects(vague, ed)), ['asunto 2:bloque_fuera_de_forma:soft']);
  assert.deepEqual(enforceEditorial(vague, ed).draft.issues, vague.issues);

  // Red de seguridad (lint): un vetado vacía el asunto en su sitio.
  const net = safetyNet(cleanDraft({ issues: ['Reforma de permisos: el Senado aprieta por el informe', 'Inversión de Johnson: fecha de inicio', ''] }), pkg, lint);
  assert.deepEqual(net.draft.issues, ['', 'Inversión de Johnson: fecha de inicio', '']);
  // Red de nivel: una frase de calma con nivel sostenido.
  const lvl = enforceLevelRules(cleanDraft({ issues: ['Reforma de permisos: la crítica se calma', 'Inversión de Johnson: fecha de inicio', ''] }), { facts: buildFactPackage(editorialInput({ sustainedLevel: SUSTAINED })).facts, sustained: true, editorial: true });
  assert.deepEqual(lvl.draft.issues, ['', 'Inversión de Johnson: fecha de inicio', '']);
  // Verificador: el asunto señalado queda en '' y los demás no se corren.
  const d = cleanDraft();
  const code = verifierBlocks(d).find((b) => b.where === 'asunto 2')!.code;
  const v = applyVerifierFindings(d, [finding(code, 'Inversión de Johnson: fecha de inicio de la expansión')]);
  assert.deepEqual(v.draft.issues, ['Reforma de permisos: el informe que pidió la senadora', '', 'Programa de Artesanía: calendario de las próximas jornadas']);
});

test('issueTitles se alinea con la tabla que se envía por el nombre del asunto, no por la posición', () => {
  const { pkg } = ctxOf();
  assert.deepEqual(composedIssueNames(pkg.facts), ISSUE_NAMES);
  assert.deepEqual(composedIssueNames(buildFactPackage(fixtureInput()).facts), []);
  const lines = ['Reforma de permisos: el informe', '', 'Programa de Artesanía: el calendario'];
  // Misma tabla: mismos índices, null donde no hay texto.
  assert.deepEqual(alignIssueTitles(lines, ISSUE_NAMES, ISSUE_NAMES.map((name) => ({ name }))), ['Reforma de permisos: el informe', null, 'Programa de Artesanía: el calendario']);
  // Entre la composición y el envío la tabla cambió de orden y entró un asunto nuevo.
  const now = [{ name: 'Programa Artesanía balance' }, { name: 'Asunto nuevo' }, { name: 'Reforma de permisos DDEC' }];
  assert.deepEqual(alignIssueTitles(lines, ISSUE_NAMES, now), ['Programa de Artesanía: el calendario', null, 'Reforma de permisos: el informe']);
  assert.deepEqual(alignIssueTitles(null, [], now), [null, null, null]);
  assert.deepEqual(alignIssueTitles(lines, ISSUE_NAMES, []), []);
});

// ------------------------------------------------------------------ integridad: atención todo o nada

test('attention es todo o nada: si una etapa le quita una oración, el bloque queda vacío', () => {
  const { ed, lint, pkg } = ctxOf();
  const two = 'Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC. Confirmar la fecha de entrega del informe.';
  // Red de seguridad: un vetado en la segunda oración.
  assert.equal(safetyNet(cleanDraft({ attention: `${two.split('. ')[0]}. Confirmar por qué el Senado aprieta.` }), pkg, lint).draft.attention, '');
  // Reglas editoriales: una cifra en una de las dos oraciones.
  assert.equal(enforceEditorial(cleanDraft({ attention: `${two} El tema sumó 22 menciones.` }), ed).draft.attention, '');
  // Verificador: señala una sola oración.
  const d = cleanDraft({ attention: two });
  const code = verifierBlocks(d).find((b) => b.where === 'atención')!.code;
  const v = applyVerifierFindings(d, [finding(code, 'Confirmar la fecha de entrega del informe.')]);
  assert.equal(v.draft.attention, '');
  assert.equal(v.log.length, 1);
  // Sin hallazgos ni defectos, queda tal cual.
  assert.equal(enforceEditorial(d, ed).draft.attention, two);
  assert.equal(safetyNet(d, pkg, lint).draft.attention, two);
});

test('attention: solo sale de un punto pendiente del analista, empieza con infinitivo y no evalúa ni apremia', () => {
  const { ed, input } = ctxOf();
  const check = (attention: string, ctx = ed) => types(editorialDefects(cleanDraft({ attention }), ctx));
  assert.deepEqual(check('Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC.'), []);
  // El analista no trajo puntos pendientes: el bloque no puede existir.
  assert.deepEqual(check('Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC.', ctxOf(input, []).ed), ['atención:atencion_fuera_de_regla:hard']);
  // No corresponde a ninguno de los puntos del analista.
  assert.deepEqual(check('Precisar la posición sobre la exclusión de Puerto Rico de la transición del PAN al SNAP.'), ['atención:atencion_fuera_de_regla:hard']);
  assert.deepEqual(check('Conviene tener a mano el informe de la reforma de permisos que pidió la senadora.'), ['atención:atencion_fuera_de_regla:hard']);
  assert.deepEqual(check('Tener a mano el informe de la reforma de permisos que pidió la senadora: es urgente.'), ['atención:atencion_fuera_de_regla:hard']);
  // Ni predice ni supone (DF, 6-dic-2026: «…ante posibles preguntas de prensa cuando se divulguen»).
  assert.deepEqual(check('Tener a mano el informe de la reforma de permisos que pidió la senadora, ante posibles preguntas de prensa.'), ['atención:atencion_fuera_de_regla:hard']);
  // Un poco larga: aviso para el corrector. Muy larga: se quita.
  const long = `Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC ${'y lo que respondió la agencia sobre ese informe '.repeat(3)}.`;
  assert.deepEqual(check(long), ['atención:atencion_fuera_de_regla:soft']);
  assert.deepEqual(check(`${long} ${long}`), ['atención:atencion_fuera_de_regla:hard']);
  for (const bad of ['Conviene tener a mano el informe de la reforma de permisos que pidió la senadora.', 'Precisar la posición sobre la exclusión de Puerto Rico de la transición del PAN al SNAP.']) {
    assert.equal(enforceEditorial(cleanDraft({ attention: bad }), ed).draft.attention, '', bad);
  }
  assert.ok(sharedWithOpenPoint('Tener a mano el informe de la reforma de permisos que la senadora pidió.', [OPEN_POINT]) >= 3);
  assert.equal(sharedWithOpenPoint('Precisar la posición sobre el PAN.', [OPEN_POINT]), 0);
});

// ------------------------------------------------------------------ viñetas con titular

test('viñetas: el titular inicial se conserva; sin cuerpo, o con el defecto en el titular, sale la viñeta entera', () => {
  const { ed } = ctxOf();
  // Mismo criterio que el render.
  for (const h of ['<strong>El Senado citó al secretario</strong> La comisión lo citó el martes 8.', '<strong>Radio Isla</strong> informó que hubo vista.', 'Sin titular. Solo texto.', `<strong>${'palabra '.repeat(15)}</strong> Texto.`]) {
    assert.equal(!!splitLead(h), splitLeadStrong(h).title !== null, h);
  }
  const d = cleanDraft();
  const code = (where: string) => verifierBlocks(d).find((b) => b.where === where)!.code;
  // El verificador quita la única oración del cuerpo: se va la viñeta.
  const one = applyVerifierFindings(d, [finding(code('viñeta 2'), 'La marcha salió a las 8:30, informó El Vocero.')]);
  assert.deepEqual(one.draft.highlights, [d.highlights[0]]);
  // Quita la segunda de dos: quedan el titular y la primera.
  const two = applyVerifierFindings(d, [finding(code('viñeta 1'), 'El DDEC la destacó el lunes 26.')]);
  assert.equal(two.draft.highlights[0], '<strong>Usuarios preguntaron por la panadería</strong> Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas.');
  assert.equal(two.draft.highlights.length, 2);
  // Señala el titular: se va la viñeta entera.
  const lead = applyVerifierFindings(d, [finding(code('viñeta 1'), 'Usuarios preguntaron por la panadería.')]);
  assert.deepEqual(lead.draft.highlights, [d.highlights[1]]);
  // Una viñeta sin hallazgos queda byte a byte igual.
  assert.equal(one.draft.highlights[0], d.highlights[0]);

  // Red del cuerpo (INT-02): quita la oración del dominio y deja el titular.
  const dom = cleanDraft({ highlights: ['<strong>La reforma recibió críticas</strong> Un abogado advirtió lagunas el miércoles 28. Ese tema concentró la mayor parte de la negatividad de la semana.'] });
  const body = enforceBodyClaims(dom, { facts: ctxOf().pkg.facts, scope: 'day', editorial: true });
  assert.deepEqual(body.draft.highlights, ['<strong>La reforma recibió críticas</strong> Un abogado advirtió lagunas el miércoles 28.']);

  // Un <strong> inicial que no es un titular se desenvuelve (el render lo trataría como titular).
  const emphasis = cleanDraft({ highlights: ['<strong>Radio Isla</strong> informó el miércoles 28 que un abogado advirtió lagunas en la reforma.'] });
  assert.deepEqual(types(editorialDefects(emphasis, ed)), ['viñeta 1:bloque_fuera_de_forma:soft']);
  assert.deepEqual(enforceEditorial(emphasis, ed).draft.highlights, ['Radio Isla informó el miércoles 28 que un abogado advirtió lagunas en la reforma.']);
  // Una viñeta sin titular es un aviso (va al corrector); el texto no se toca.
  const plain = cleanDraft({ highlights: ['Un usuario preguntó la dirección.'] });
  assert.deepEqual(types(editorialDefects(plain, ed)), ['viñeta 1:bloque_fuera_de_forma:soft']);
  assert.deepEqual(enforceEditorial(plain, ed).draft.highlights, plain.highlights);
});

test('un ciudadano particular no se nombra: quien comenta una publicación de la agencia es «un usuario»', () => {
  const { lint, pkg, input } = ctxOf();
  // En el fixture, «Usuario A» comenta una publicación del DDEC; «El Vocero» y «Radio Isla» firman notas.
  assert.deepEqual(lint.privateNames, ['usuario a', 'usuario b', 'usuario c']);
  const t = (text: string) => codeLint(text, 'viñeta 1', lint).map((d) => `${d.type}:${d.quote}`);
  assert.deepEqual(t('Usuario A comentó en Facebook la publicación del DDEC del lunes 26.'), ['particular_nombrado:Usuario A']);
  assert.deepEqual(t('Un usuario comentó en Facebook la publicación del DDEC del lunes 26.'), []);
  assert.deepEqual(t('El Vocero informó que la gobernadora firmó 13 medidas.'), []);
  // La red de seguridad quita la oración que lo nombra; si era todo el cuerpo de la viñeta, sale la viñeta.
  const d = cleanDraft({
    paragraph: 'La gobernadora firmó 13 medidas el domingo, informó El Vocero. Usuario B preguntó dónde queda la panadería.',
    highlights: ['<strong>Un usuario preguntó por la panadería</strong> Usuario A comentó el domingo la publicación del lunes 26.'],
  });
  const net = safetyNet(d, pkg, lint);
  assert.equal(net.draft.paragraph, 'La gobernadora firmó 13 medidas el domingo, informó El Vocero.');
  assert.deepEqual(net.draft.highlights, []);
  // La web no tiene esta regla.
  assert.deepEqual(codeLint('Usuario A comentó la publicación.', 'párrafo', buildLintContext(pkg, input.samples)), []);
});

test('la conversación como sujeto («dominó la conversación») es un aviso para el corrector: no se quita', () => {
  const { ed } = ctxOf();
  const d = cleanDraft({
    context: 'La semana estuvo marcada por el debate sobre la reforma de permisos: un abogado advirtió lagunas el miércoles 28.',
    highlights: ['<strong>Las menciones del domingo giraron en torno a la panadería</strong> Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas.'],
    insights: { negative: [], neutral: ['El anuncio de la panadería dominó la conversación el lunes 26, según Radio Isla.'], positive: [] },
  });
  assert.deepEqual(types(editorialDefects(d, ed)), ['contexto:dominio_sin_respaldo:soft', 'viñeta 1:dominio_sin_respaldo:soft', 'insight neutral 1:dominio_sin_respaldo:soft']);
  const r = enforceEditorial(d, ed);
  assert.equal(r.draft.context, d.context);
  assert.deepEqual(r.draft.highlights, d.highlights);
  // Lo que es del hecho no se marca.
  assert.deepEqual(editorialDefects(cleanDraft({ context: 'El Senado dominó la votación del martes 27, informó El Vocero.' }), ed), []);
});

test('la oración que se apoyaba en una que se quitó sale con ella', () => {
  assert.equal(dependsOnPreviousSentence('Lo informaron Jay Fonseca y Foro Noticioso.'), true);
  assert.equal(dependsOnPreviousSentence('La licenciada advirtió ese mismo día en Radio Isla que el comité incumple la ley.'), true);
  assert.equal(dependsOnPreviousSentence('También lo difundió el Gobierno.'), true);
  assert.equal(dependsOnPreviousSentence('La gobernadora anunció el comité.'), false);
  assert.equal(dependsOnPreviousSentence('Esta semana el Senado aprobó la medida.'), false);
  assert.equal(dependsOnPreviousSentence('La publicación del lunes recibió comentarios.'), false);
  const bad = (s: string): CodeDefect[] => (s.includes('comité') ? [{ where: 'insight neutral 1', type: 'verificador', quote: 'x', severity: 'hard' }] : []);
  const text = 'La gobernadora anunció el comité el jueves 3. Lo informaron Jay Fonseca y Foro Noticioso. El Vocero publicó la lista el viernes 4.';
  const r = pruneSentences(text, 'item', bad, { editorial: true });
  assert.equal(r.text, 'El Vocero publicó la lista el viernes 4.');
  assert.deepEqual(r.removed.map((x) => x.reasons[0].type), ['verificador', 'bloque_fuera_de_forma']);
  // Sin la bandera (perfiles de la web) no hay cascada: el comportamiento de siempre.
  assert.equal(pruneSentences(text, 'item', bad).text, 'Lo informaron Jay Fonseca y Foro Noticioso. El Vocero publicó la lista el viernes 4.');
});

// ------------------------------------------------------------------ nivel en modo editorial

test('nivel: en un correo editorial no se pide ni se inyecta el nivel; la variación se quita y «no se calma» se conserva', () => {
  const input = editorialInput({ sustainedLevel: SUSTAINED });
  const { ed, pkg } = ctxOf(input);
  const raw = cleanDraft({
    headline: 'La controversia por los permisos va bajando',
    paragraph: 'Las menciones bajaron el domingo. La gobernadora firmó 13 medidas, informó El Vocero. La conversación sobre la reforma se calma.',
  });
  // Perfil de la web: la variación sin nivel es un aviso y el código AÑADE el nivel.
  const web = { facts: pkg.facts, sustained: true };
  assert.deepEqual(directionLevelDefects(raw, web).map((d) => `${d.where}:${d.type}`), ['titular:mejora_con_nivel_sostenido', 'párrafo:mejora_con_nivel_sostenido', 'párrafo:direccion_sin_nivel']);
  assert.match(enforceLevelRules(raw, web).draft.paragraph, /\{\{level_14_neg_pct\}\}/);
  // Correo editorial: no existe direccion_sin_nivel y no se inyecta nada; la calma sí se marca (titular incluido).
  const edLevel = { facts: pkg.facts, sustained: true, editorial: true };
  assert.deepEqual(directionLevelDefects(raw, edLevel).map((d) => `${d.where}:${d.type}`), ['titular:mejora_con_nivel_sostenido', 'párrafo:mejora_con_nivel_sostenido']);
  const lvl = enforceLevelRules(raw, edLevel);
  assert.equal(lvl.draft.headline, '');
  assert.equal(lvl.draft.paragraph, 'Las menciones bajaron el domingo. La gobernadora firmó 13 medidas, informó El Vocero.');
  assert.doesNotMatch(JSON.stringify(lvl.draft), /level_/);
  // La oración que dice que el volumen baja es cifra_en_prosa y la quita la red editorial.
  assert.ok(editorialDefects(raw, ed).some((d) => d.where === 'párrafo' && d.type === 'cifra_en_prosa' && d.quote === 'menciones bajaron'));
  assert.equal(enforceEditorial(lvl.draft, ed).draft.paragraph, 'La gobernadora firmó 13 medidas, informó El Vocero.');
  // Sin nivel sostenido, «se calma» no es un defecto de nivel.
  assert.deepEqual(directionLevelDefects(raw, { facts: pkg.facts, sustained: false, editorial: true }), []);
});

test('contexto del prompt: el correo editorial no ofrece el nivel ni las cifras de los asuntos como texto', () => {
  const input = editorialInput({ sustainedLevel: SUSTAINED });
  const pkg = buildFactPackage(input);
  const web = interpretationContext(SUSTAINED, OPEN_ISSUES);
  assert.match(web, /\{\{level_14_neg_pct\}\}/);
  assert.match(web, /\{\{issue_1_days_open\}\}/);
  const ed = interpretationContext(SUSTAINED, OPEN_ISSUES, { editorial: true });
  assert.doesNotMatch(ed, /\{\{/);
  assert.doesNotMatch(ed, /\d+ ?%/);
  assert.match(ed, /¿Nivel sostenido\? SÍ\./);
  assert.match(ed, /- asunto 2: «Inversión Johnson Añasco» · abierto desde el martes 20 de octubre\./);
  assert.match(ed, /3 líneas, EN ESTE MISMO ORDEN/);

  // Diario: hechos sin llaves (no se usan marcadores) y la lista de días pico.
  const daily = buildPromptContext(COMPOSER_PROFILES.daily, input, pkg, input.samples).header;
  assert.doesNotMatch(daily, /\{\{/);
  assert.match(daily, /- day_total = 64 {2}\(menciones del domingo 1 de noviembre\)/);
  assert.match(daily, /NO se escriben en el texto\):/);
  // El nivel y las cifras de los asuntos tienen su tarjeta y su tabla: no se ofrecen como hechos.
  assert.doesNotMatch(daily, /level_14|issue_1_/);
  assert.match(daily, /DÍAS PICO[^\n]*\n- Martes 27 \(martes 27 de octubre\)\n- Miércoles 28 \(miércoles 28 de octubre\)\n- Jueves 29 \(jueves 29 de octubre\)/);
  // Semanal: con llaves, porque la comparación puede citar una.
  const weekly = buildPromptContext(COMPOSER_PROFILES.weekly, input, pkg, input.samples).header;
  assert.match(weekly, /- \{\{week_total\}\} = 699/);
  assert.doesNotMatch(weekly, /level_14|issue_1_/);
  assert.match(weekly, /cada ítem de comparison puede citar UNA con su marcador/);
  // La web: el encabezado de siempre.
  assert.match(buildPromptContext(COMPOSER_PROFILES.overview, input, pkg, input.samples).header, /HECHOS \(únicas cifras permitidas; refiérelas con el marcador\):\n- \{\{week_total\}\}/);
});

// ------------------------------------------------------------------ días pico

test('días pico: los calcula el código; una línea vale solo si es de uno de esos días y tiene su forma', () => {
  const { ed, pkg } = ctxOf();
  assert.deepEqual(peakDays(pkg).map((p) => `${p.short}|${p.total}`), ['Martes 27|155', 'Miércoles 28|167', 'Jueves 29|105']);
  const out = (peaks: string[]) => enforceEditorial(cleanDraft({ peaks }), ed).draft.peaks;
  assert.deepEqual(out(['Martes 27: el DDEC publica el balance del programa.', 'miércoles 28: un abogado advierte lagunas en la reforma.']), ['Martes 27: el DDEC publica el balance del programa.', 'miércoles 28: un abogado advierte lagunas en la reforma.']);
  // Día que no es pico, forma libre, día repetido y línea con una cifra: quedan vacías (la red de seguridad las saca de la lista).
  assert.deepEqual(out(['Lunes 26: el DDEC destaca una panadería.', 'El martes hubo actividad.', 'Martes 27: el DDEC publica el balance.', 'Martes 27: un usuario pregunta.']), ['', '', 'Martes 27: el DDEC publica el balance.', '']);
  assert.deepEqual(out(['Miércoles 28: fue el día con más menciones.']), ['']);
  assert.deepEqual(out(['Miércoles 28 de octubre: un abogado advierte lagunas en la reforma.']), ['Miércoles 28 de octubre: un abogado advierte lagunas en la reforma.']);
  // Todo o nada: si pierde una oración, pierde su «Miércoles 28:».
  assert.deepEqual(out(['Miércoles 28: un abogado advierte lagunas. Hubo 167 menciones.']), ['']);
  const { lint } = ctxOf();
  assert.deepEqual(safetyNet(cleanDraft({ peaks: ['', 'Martes 27: el DDEC publica el balance.'] }), pkg, lint).draft.peaks, ['Martes 27: el DDEC publica el balance.']);
});

// ------------------------------------------------------------------ reemplazos sin cifras

test('reemplazos deterministas de un correo editorial: sin conteos', () => {
  const { pkg, lint } = ctxOf();
  assert.equal(deterministicHeadline(pkg, 'day', { editorial: true }), 'Resumen del domingo 1 de noviembre');
  assert.equal(deterministicHeadline(pkg, 'period', { editorial: true }), 'Resumen del lunes 26 de octubre al domingo 1 de noviembre');
  assert.equal(deterministicParagraph(pkg, 'day', { editorial: true }), 'La conversación del domingo 1 de noviembre está resumida en las cifras y en los demás bloques de este correo.');
  for (const t of [deterministicHeadline(pkg, 'day', { editorial: true }), deterministicParagraph(pkg, 'period', { editorial: true })]) {
    assert.deepEqual(codeLint(t, 'párrafo', lint), [], t);
  }
  // La web conserva los suyos.
  assert.equal(deterministicHeadline(pkg), 'Domingo 1 de noviembre: 64 menciones, 4 negativas y 6 positivas');

  const empty = cleanDraft({ paragraph: 'Hubo 999 menciones.', headline: 'El Senado aprieta al DDEC' });
  // 1) el candidato de quien llama; 2) el contexto, que sube a párrafo; 3) la oración mínima.
  const a = safetyNet(empty, pkg, lint, 'day', { paragraphFallback: 'La gobernadora firmó 13 medidas, informó El Vocero.', headlineFallback: 'La gobernadora firmó trece medidas' });
  assert.equal(a.draft.paragraph, 'La gobernadora firmó 13 medidas, informó El Vocero.');
  assert.equal(a.draft.headline, 'La gobernadora firmó trece medidas');
  assert.ok(a.log.some((l) => l.action === 'titular_revertido'));
  const b = safetyNet(empty, pkg, lint, 'day', { paragraphFallback: 'Hubo 64 menciones.' });
  assert.equal(b.draft.paragraph, empty.context);
  assert.equal(b.draft.context, '');
  assert.equal(b.draft.headline, 'Resumen del domingo 1 de noviembre');
  const c = safetyNet({ ...empty, context: '' }, pkg, lint, 'day');
  assert.equal(c.draft.paragraph, 'La conversación del domingo 1 de noviembre está resumida en las cifras y en los demás bloques de este correo.');
  assert.deepEqual(hardDefects(lintDraft(c.draft, lint)), []);
});

// ------------------------------------------------------------------ prompts

test('prompts: regla de cifras, excepción a la regla 07 y versiones', () => {
  assert.equal(COMPOSER_PROMPT_VERSION, 'composer-prompts-v2.0');
  assert.equal(COMPOSER_VERSION, 'composer-2.0.0');
  assert.ok(COMPOSER_VERSION.length <= 24);
  // Las reglas del equipo de la web no cambian; las del correo cambian solo la de cifras.
  assert.equal(buildTeamRules(), COMPOSER_TEAM_RULES);
  assert.match(COMPOSER_TEAM_RULES, /- CIFRAS: no escribas cifras propias\. Todo número sale de un marcador \{\{id\}\}/);
  assert.doesNotMatch(COMPOSER_TEAM_RULES_EDITORIAL, /Todo número sale de un marcador/);
  assert.match(COMPOSER_TEAM_RULES_EDITORIAL, /- CIFRAS: el lector ya ve las cifras en las tarjetas, las tablas y la gráfica/);
  const lines = (s: string) => s.split('\n').filter((l) => !l.startsWith('- CIFRAS'));
  assert.deepEqual(lines(COMPOSER_TEAM_RULES_EDITORIAL), lines(COMPOSER_TEAM_RULES));

  for (const id of ['daily', 'weekly'] as const) {
    const p = COMPOSER_PROFILES[id];
    assert.match(p.systemBase, /EXCEPCIÓN ÚNICA A LA REGLA 07: el bloque attention/, id);
    assert.match(p.systemBase, /En TODOS los demás bloques la regla 07 sigue intacta/, id);
    assert.match(p.systemBase, /07\. SE DESCRIBE, NO SE RECOMIENDA\./, id); // la constitución va entera
    assert.match(p.writerTask, /REGLA DE CIFRAS \(todos los bloques\)/, id);
    assert.match(p.writerTask, /- deck \(bajada\)/, id);
    assert.match(p.writerTask, /- attention \(«Atención prioritaria sugerida»\)/, id);
    // Ya no se pide el nivel a 14 y 28 días en la prosa.
    assert.doesNotMatch(p.writerTask, /level_14_neg_pct/, id);
    assert.doesNotMatch(p.qaTask, /sin el nivel a 14 y 28 días/, id);
    assert.match(p.qaTask, /tipo 'cifra_en_prosa'/, id);
    assert.match(p.qaTask, /tipo 'recomendacion'/, id);
    assert.match(p.correctorTask, /defecto de código 'cifra_en_prosa'/, id);
    assert.match(p.analystTask, /'open_points'/, id);
  }
  assert.match(COMPOSER_PROFILES.daily.writerTask, /No uses marcadores \{\{id\}\} en ningún bloque\.\n/);
  assert.match(COMPOSER_PROFILES.weekly.writerTask, /cada ítem de comparison puede llevar UN marcador como máximo/);
  // La web: sin nada de esto.
  for (const id of ['overview', 'scorecard', 'light'] as const) {
    const p = COMPOSER_PROFILES[id];
    assert.doesNotMatch(p.systemBase + p.writerTask + p.qaTask + p.correctorTask + p.analystTask, /cifra_en_prosa|open_points|REGLA 07|attention/, id);
  }
});

// ------------------------------------------------------------------ de punta a punta

const FINDINGS = {
  threads: [{ id: 't1', what: 'La gobernadora firmó 13 medidas, según informó El Vocero', evidence: ['D5'], kind: 'noticia_del_dia', who_said: 'El Vocero' }],
  week: { negative: [], neutral: [], positive: [] },
  open_points: [{ what: OPEN_POINT, evidence: ['D5'], who_said: 'El Vocero', dates: 'domingo 1 de noviembre' }],
};
/** El texto de antes: conteos, porcentajes, nivel y comparaciones de volumen en casi todos los bloques. */
const VOLUMETRIC = {
  headline: 'La gobernadora firmó trece medidas y el Senado pidió el informe de permisos',
  deck: 'Fue el día de menor volumen de la semana, con {{day_total}} menciones frente a 167 del miércoles. El Vocero informó que el contrato es de $2.5 millones.',
  paragraph: 'La semana cerró con {{week_total}} menciones, 37 % más que la anterior. El nivel a 14 días se ubica en 18 %.',
  context: 'El miércoles 28, un abogado advirtió en Radio Isla que la reforma de permisos tiene lagunas. Las menciones bajaron desde entonces.',
  highlights: [
    '<strong>Usuarios preguntaron por la panadería</strong> Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas. El tema tuvo más menciones que la reforma.',
    '<strong>El domingo fue el día más flojo</strong> Hubo {{day_total}} menciones, {{day_neg}} negativas.',
  ],
  insights: {
    negative: ['A 14 días el 18 % de las menciones totales es negativo y a 28 días el 23 %.'],
    neutral: ['Usuarios en Facebook preguntaron el domingo por la panadería del Mes de la Manufactura.'],
    positive: [],
  },
  attention: 'Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC. Es urgente: el tema sumó 22 menciones.',
  issues: ['Reforma de permisos: el informe que pidió la senadora', 'Inversión de Johnson: 22 menciones y 55 % negativas', 'Programa de Artesanía: sin punto pendiente'],
  peaks: ['Miércoles 28: fue el día con más menciones, 167.', 'Martes 27: el DDEC publica el balance del programa.'],
};

function mockLlm(handlers: Partial<Record<ComposerLlmRequest['role'], (req: ComposerLlmRequest) => unknown>>) {
  const calls: ComposerLlmRequest[] = [];
  const llm: ComposerLlm = { async invokeTool(req) { calls.push(req); const h = handlers[req.role]; if (!h) throw new Error(`sin handler para ${req.role}`); return h(req); } };
  return { llm, calls };
}
const fast = { sleep: async () => {}, backoffMs: 0, retries: 1 };

test('compose diario: del borrador lleno de cifras sale un texto sin conteos, con los asuntos en su sitio y sin residuales', async () => {
  // El corrector no arregla nada: todo el trabajo queda para el código.
  const { llm, calls } = mockLlm({ analyst: () => FINDINGS, writer: () => VOLUMETRIC, qa: () => ({ defects: [] }), corrector: () => VOLUMETRIC, verifier: () => ({ findings: [] }) });
  const r = await compose('daily', editorialInput(), { llm, ...fast });
  assert.deepEqual(calls.map((c) => c.role), ['analyst', 'writer', 'qa', 'corrector', 'verifier']);
  const f = r.final;
  assert.equal(f.headline, VOLUMETRIC.headline);
  assert.equal(f.deck, 'El Vocero informó que el contrato es de $2.5 millones.');
  // El párrafo era solo cifras: lo reemplaza el hecho del hilo principal del analista, no un párrafo de conteos.
  assert.equal(f.paragraph, 'La gobernadora firmó 13 medidas, según informó El Vocero.');
  assert.equal(f.context, 'El miércoles 28, un abogado advirtió en Radio Isla que la reforma de permisos tiene lagunas.');
  assert.deepEqual(f.highlights, ['<strong>Usuarios preguntaron por la panadería</strong> Varios usuarios preguntaron el domingo dónde queda la panadería de Caguas.']);
  assert.deepEqual(f.insights, { negative: [], neutral: ['Usuarios en Facebook preguntaron el domingo por la panadería del Mes de la Manufactura.'], positive: [] });
  // Todo o nada: la segunda oración apremiaba y traía un conteo.
  assert.equal(f.attention, '');
  // Posicional: el 2 y el 3 quedan vacíos, el 1 no se mueve.
  assert.deepEqual(f.issues, ['Reforma de permisos: el informe que pidió la senadora', '', '']);
  assert.deepEqual(f.peaks, ['Martes 27: el DDEC publica el balance del programa.']);
  // Ni una cifra de la conversación en la prosa, ni un defecto duro.
  for (const u of listDraftUnits(f)) assert.deepEqual(findProseFigures(u.text), [], u.where);
  assert.doesNotMatch(JSON.stringify(f), /\{\{|menciones|%/);
  assert.deepEqual(r.composition.residualCodeProblems, []);
  // El corrector recibió los defectos con su explicación.
  assert.ok(r.composition.qa.code.some((d) => d.type === 'cifra_en_prosa' && d.where === 'bajada'));
  assert.ok(r.composition.qa.code.some((d) => d.type === 'atencion_fuera_de_regla'));
  assert.ok(r.composition.qa.code.some((d) => d.type === 'bloque_fuera_de_forma' && d.where === 'asunto 3'));
  assert.match(calls[3].user, /defecto de código 'cifra_en_prosa'/);
  // El archivo conserva los borradores con sus bloques nuevos.
  assert.equal(r.composition.draft1Raw?.deck, VOLUMETRIC.deck);
  assert.equal(r.composition.composerVersion, 'composer-2.0.0');
  assert.ok(r.composition.safetyNetLog.some((l) => l.action === 'parrafo_reemplazado' && l.after === f.paragraph));

  // Lo que se le manda a cada rol.
  const [analyst, writer, qa, , verifier] = calls;
  assert.ok((analyst.tool.input_schema as { properties: Record<string, unknown> }).properties.open_points);
  assert.match(analyst.user, /'open_points'/);
  assert.match(writer.system, /EXCEPCIÓN ÚNICA A LA REGLA 07/);
  assert.match(writer.system, /- CIFRAS: el lector ya ve las cifras/);
  assert.doesNotMatch(writer.user, /\{\{day_total\}\}/); // el diario no ofrece marcadores
  assert.match(writer.user, /"open_points"/); // los hallazgos llevan los puntos pendientes
  assert.match(qa.user, /BAJADA: Fue el día de menor volumen de la semana, con 64 menciones/);
  assert.match(verifier.user, /\(bajada\) El Vocero informó que el contrato es de \$2\.5 millones\./);
  assert.match(verifier.user, /BLOQUES DEL CORREO:/);
});

test('compose diario: lo que quita el verificador respeta los bloques; si deja vacío el párrafo, sube el contexto', async () => {
  const draft = cleanDraft();
  const { llm } = mockLlm({
    analyst: () => FINDINGS, writer: () => draft, qa: () => ({ defects: [] }),
    verifier: (req) => {
      const code = (where: string) => req.user.match(new RegExp(`\\[(B\\d+)\\] \\(${where}\\)`))![1];
      return { findings: [
        { block: code('párrafo'), quote: 'La gobernadora firmó 13 medidas el domingo, informó El Vocero.', type: 'fecha', why: 'x', evidence: 'y' },
        { block: code('párrafo'), quote: 'La Ley 239-2026 entra en vigor en 2028.', type: 'cifra', why: 'x', evidence: 'y' },
        { block: code('atención'), quote: 'Tener a mano el informe de la reforma de permisos que la senadora pidió al DDEC.', type: 'otro', why: 'x', evidence: 'y' },
        { block: code('asunto 2'), quote: 'Inversión de Johnson: fecha de inicio de la expansión', type: 'otro', why: 'x', evidence: 'y' },
        { block: code('día pico 1'), quote: 'Martes 27: el DDEC publica el balance del programa.', type: 'fecha', why: 'x', evidence: 'y' },
      ] };
    },
  });
  const r = await compose('daily', editorialInput(), { llm, ...fast });
  assert.equal(r.composition.correctorRan, false);
  assert.equal(r.final.paragraph, draft.context);
  assert.equal(r.final.context, '');
  assert.equal(r.final.attention, '');
  assert.deepEqual(r.final.issues, [draft.issues![0], '', draft.issues![2]]);
  assert.deepEqual(r.final.peaks, [draft.peaks![1]]);
  assert.equal(r.composition.verifier?.unapplied.length, 0);
  assert.deepEqual(r.composition.residualCodeProblems, []);
});

test('compose semanal: la comparación conserva su única cifra y pierde la segunda', async () => {
  const draft = {
    ...cleanDraft(),
    comparison: [
      '<strong>La reforma de permisos entró a la conversación</strong> El tema sumó {{topic_1}} menciones esta semana.',
      '<strong>La semana tuvo otro volumen</strong> Las menciones pasaron de {{prev_week_total}} a {{week_total}}.',
    ],
  };
  const { llm } = mockLlm({ analyst: () => FINDINGS, writer: () => draft, qa: () => ({ defects: [] }), corrector: () => draft, verifier: () => ({ findings: [] }) });
  const input = editorialInput();
  input.window = { ...input.window, dayYmd: null };
  const r = await compose('weekly', input, { llm, ...fast });
  assert.deepEqual(r.final.comparison, ['<strong>La reforma de permisos entró a la conversación</strong> El tema sumó 269 menciones esta semana.']);
  assert.equal(r.subject?.startsWith('[Semanal] DDEC · '), true);
  assert.deepEqual(r.composition.residualCodeProblems, []);
});
