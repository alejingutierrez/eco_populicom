/**
 * Render del correo diario en el cromo «Primera plana» (dic 2026): el camino
 * legacy (sin `interpretation`), lo que añade el motor y los textos
 * editoriales (bajada, contexto, atención, asuntos con nombre y días pico).
 * Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/email/render-daily-report.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildDailyMethodologyNote, dailyPreheader, renderDailyReportHtml, type DailyReportRenderData } from './render-daily-report';
import { formatDelta, formatMetric } from '../format/metrics-display';
import { findVetoed } from '../composer/vetoed';
import type { OpenIssuesResult } from '../narratives/open-issues';
import type { SustainedLevel } from '../narratives/sustained-level';

const BASE: DailyReportRenderData = {
  agencyName: 'Agencia de Prueba',
  agencyShortName: 'AP',
  agencyKicker: 'AP · Agencia de Prueba',
  periodLabel: '26 oct – 1 nov 2026',
  updatedAtLabel: '2 nov, 6:00 a.m. AST',
  totals: { negative: 58, neutral: 502, positive: 139, total: 699 },
  deltaVsPrev: { negative: 20, neutral: 5, positive: 1400 },
  deltaDisplay: {
    negative: formatDelta(58, 48, { kind: 'percent', decimals: 0 }),
    neutral: formatDelta(502, 478, { kind: 'percent', decimals: 0 }),
    positive: formatDelta(139, 9, { kind: 'percent', decimals: 0 }),
  },
  dailySeries: [
    { date: '2026-10-26', dayLabel: 'lun 26', negative: 3, neutral: 60, positive: 37 },
    { date: '2026-10-27', dayLabel: 'mar 27', negative: 12, neutral: 104, positive: 39 },
    { date: '2026-10-28', dayLabel: 'mié 28', negative: 15, neutral: 130, positive: 22 },
    { date: '2026-10-29', dayLabel: 'jue 29', negative: 10, neutral: 80, positive: 15 },
    { date: '2026-10-30', dayLabel: 'vie 30', negative: 10, neutral: 60, positive: 10 },
    { date: '2026-10-31', dayLabel: 'sáb 31', negative: 4, neutral: 14, positive: 10 },
    { date: '2026-11-01', dayLabel: 'dom 1', negative: 4, neutral: 54, positive: 6 },
  ],
  topicsTable: [
    { topic: 'Desarrollo Empresarial', subtopics: 'Pymes', total: 400, secondaryCount: 3, negative: 20, neutral: 300, positive: 80 },
    { topic: 'Manufactura', subtopics: '', total: 200, secondaryCount: 0, negative: 30, neutral: 150, positive: 20 },
    { topic: 'Sin clasificar', subtopics: 'En proceso', total: 99, secondaryCount: 0, negative: 8, neutral: 52, positive: 39, isUnclassified: true },
  ],
  insights: { negative: ['Un usuario criticó la demora de un trámite.'], neutral: [], positive: ['Varios usuarios felicitaron a una panadería.'] },
  dailySummary: {
    label: 'Resumen del día · 1 nov',
    headline: 'Comentarios a una publicación del lunes 26 dominaron el domingo',
    paragraph: 'El domingo hubo <strong>64 menciones</strong>.',
    highlights: ['Un usuario preguntó por la dirección.'],
  },
  metrics: {
    crisis: { display: formatMetric('crisis', 0.12), delta: formatDelta(12, 15, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true }) },
    bhi: { display: formatMetric('bhi', 0.6) },
    nss: { display: formatMetric('nss', 11.5), delta: formatDelta(11.5, 9, { kind: 'absolute', decimals: 1 }) },
  },
  overviewUrl: 'https://citizenecho.com/overview?agency=ap',
};

const ISSUES = {
  agency: { slug: 'ap', name: 'Agencia de Prueba', short: 'la agencia', article: 'la' },
  asOf: '2026-11-01',
  windows: { week: { from: '2026-10-26', to: '2026-11-01' }, prevWeek: { from: '2026-10-19', to: '2026-10-25' } },
  issues: [{
    id: 'a', name: 'Programa de pymes', lead: null, narrativeIds: ['a'], week: 40, prevWeek: 12, negWeek: 4, posWeek: 10, negPct: 10,
    openSince: '2026-10-20', firstEverDay: '2026-10-20', daysOpen: 13, reopened: false, lastDay: '2026-11-01', stage: 'rising',
    voice: null, voices: 6, score: 44,
  }],
  openCount: 1,
  coverage: { weekTotal: 699, inIssues: 40, pct: 6 },
  thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
} as OpenIssuesResult;

const LEVEL = {
  asOf: '2026-11-01',
  thresholds: { negPct: 30, nss: -20, minBase: 30 },
  d14: { days: 14, startYmd: '2026-10-19', endYmd: '2026-11-01', total: 1200, negative: 216, neutral: 900, positive: 84, enoughBase: true, negPct: 18, nss: -11, overNegPct: false, underNss: false },
  d28: { days: 28, startYmd: '2026-10-05', endYmd: '2026-11-01', total: 2400, negative: 792, neutral: 1500, positive: 108, enoughBase: true, negPct: 33, nss: -29, overNegPct: true, underNss: true },
  sustained: false,
} as SustainedLevel;

/** El motor completo, con los textos editoriales de «Primera plana». */
const FULL: DailyReportRenderData = {
  ...BASE,
  issueDateLabel: 'lunes 2 nov 2026',
  heroImage: { url: 'https://example.com/foto.jpg', caption: 'Foto: ejemplo.com · 1 nov' },
  dailySummary: {
    ...BASE.dailySummary,
    paragraph: 'Los comentarios siguieron llegando el domingo a la publicación del lunes 26.',
    highlights: [
      '<strong>Un usuario pidió la dirección de la oficina</strong> Lo hizo en un comentario a la publicación.',
      '<strong>La agencia publicó los pasos del trámite</strong> Los difundió en su página.',
    ],
  },
  interpretation: {
    insightsWindowLabel: 'últimos 7 días',
    composition: { weekPct: 82.8, prevWeekPct: 40.2 },
    methodologyNote: buildDailyMethodologyNote({ periodLabel: BASE.periodLabel, dayLabel: 'domingo 1 de noviembre', minDeltaBase: 30 }),
    sustainedLevel: LEVEL,
    openIssues: ISSUES,
    editorial: {
      deck: 'La mayoría fueron preguntas sobre los requisitos del programa.',
      context: 'El programa se había anunciado el lunes 26 en la página de la agencia.',
      attention: 'Tener a mano la lista de requisitos y la fecha límite.',
      issueTitles: ['Programa de pymes: requisitos y fecha límite'],
      peaks: ['Miércoles 28: la agencia responde las preguntas más repetidas'],
    },
  },
};

const h1 = (html: string) => (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) ?? [])[1] ?? '';
/** La celda que abre una cabeza de sección (lleva o no el filete). */
const head = (html: string, label: string) => {
  const i = html.indexOf(label);
  return html.slice(html.lastIndexOf('<td', i), i);
};

/**
 * Huella del HTML legacy (sin `interpretation`) sobre este fixture, con el
 * cromo «Primera plana». Si cambia, el correo legacy cambió: un cambio
 * intencional del diseño —también del kit `frontpage`— debe actualizar la
 * huella en el mismo PR.
 */
const LEGACY_SHA256 = '35e3b1f0f807a35028decc3e788d7836041802dae9201d469642d160e508462c';

test('legacy: sin interpretation el HTML no cambia (huella)', () => {
  const html = renderDailyReportHtml(BASE);
  assert.equal(createHash('sha256').update(html).digest('hex'), LEGACY_SHA256);
});

test('legacy: titular, párrafo, viñetas en lista, lo que se dijo y cifras; sin los bloques del motor', () => {
  const html = renderDailyReportHtml(BASE);
  assert.ok(html.includes('>AYER · 1 NOV</div>'));
  assert.equal(h1(html), 'Comentarios a una publicación del lunes 26 dominaron el domingo');
  assert.ok(html.includes('El domingo hubo <strong>64 menciones</strong>.'));
  // Viñetas sin titular (texto legacy): en lista, bajo «Para resaltar».
  assert.ok(html.includes('PARA RESALTAR'));
  assert.ok(html.includes('Un usuario preguntó por la dirección.'));
  assert.ok(html.includes('LO QUE SE DIJO EN LA SEMANA'));
  assert.ok(html.includes('Un usuario criticó la demora de un trámite.'));
  assert.ok(html.includes('LA SEMANA EN CIFRAS'));
  assert.ok(html.includes('26 oct – 1 nov 2026 · contra los 7 días previos'));
  assert.ok(html.includes('ABRIR EL DASHBOARD'));
  for (const absent of ['TAMBIÉN AYER', 'ATENCIÓN PRIORITARIA', 'ASUNTOS ABIERTOS', 'EL CONTEXTO', 'class="deck"', '>últimos 7 días</td>', 'Nivel de negatividad', 'comentarios de usuarios en publicaciones', 'reacción tardía', '<img']) {
    assert.ok(!html.includes(absent), `no debe traer «${absent}»`);
  }
  // Sin nota de metodología, el pie lleva la nota completa del tipo.
  assert.ok(html.includes('Recibes el reporte diario cada mañana con la conversación de los últimos 7 días. Los conteos cubren'));
});

test('cifras: menciones, negativas, indicador de crisis y sentimiento neto, con su variación', () => {
  const html = renderDailyReportHtml(BASE);
  for (const label of ['Menciones', 'Negativas', 'Indicador de crisis', 'Sentimiento neto']) assert.ok(html.includes(`>${label}</div>`), label);
  assert.match(html, /class="fig-v"[^>]*>699</);
  assert.ok(html.includes('en 7 días'));
  assert.match(html, /class="fig-v"[^>]*>58</);
  // Negativas +21 %: que suba es malo, va en rojo. El indicador bajó 3 puntos: en verde.
  assert.match(html, /color:#9B1C12;white-space:nowrap;">↑ 21%</);
  assert.match(html, /color:#17693F;white-space:nowrap;">↓ 3 puntos</);
  assert.match(html, /class="fig-v"[^>]*>\+11\.5</);
  assert.ok(html.includes('Ayer, dom 1: <strong style="color:#121212;">64</strong> menciones, <strong style="color:#121212;">4</strong> negativas'));
  assert.ok(html.includes('aria-label="Menciones por día (en rojo, las negativas): lun 26: 100 menciones, 3 negativas;'));
  // Tópicos: los nombrados y, en gris, lo que está sin clasificar.
  assert.ok(html.includes('>Desarrollo Empresarial</td>'));
  // MET-04: la cifra es la del tema principal; en gris, en cuántas aparece (400 + 3 secundarias).
  assert.ok(html.includes('>400 <span'));
  assert.ok(html.includes('· aparece en 403</span></td>'));
  // Sin secundarias no se añade nada.
  assert.ok(html.includes('>200</td>'));
  assert.ok(html.includes('>Sin clasificar</td>'));
});

test('sin métricas (bundle viejo del lambda): las cuatro cifras son los conteos', () => {
  const html = renderDailyReportHtml({ ...BASE, metrics: undefined });
  for (const label of ['Menciones', 'Negativas', 'Neutrales', 'Positivas']) assert.ok(html.includes(`>${label}</div>`), label);
  assert.ok(!html.includes('>Indicador de crisis</div>'));
  assert.match(html, /class="fig-v"[^>]*>139</);
});

test('tópicos: los cinco mayores con nombre y el resto plegado en «Otros tópicos»', () => {
  const topic = (name: string, total: number) => ({ topic: name, subtopics: '', total, secondaryCount: 0, negative: 0, neutral: total, positive: 0 });
  const html = renderDailyReportHtml({
    ...BASE,
    topicsTable: [topic('Uno', 60), topic('Dos', 50), topic('Tres', 40), topic('Cuatro', 30), topic('Cinco', 20), topic('Seis', 7), topic('Siete', 5), { ...topic('Otros tópicos (3)', 4), isOther: true }],
  });
  assert.ok(html.includes('>Cinco</td>'));
  assert.ok(!html.includes('>Seis</td>'));
  // 7 + 5 plegados + los 4 que ya venían agregados; el rótulo va plano para no mentir con el «(3)».
  assert.ok(html.includes('>Otros tópicos</td>'));
  assert.ok(html.includes('>16</td>'));
  assert.ok(renderDailyReportHtml({ ...BASE, topicsTable: [] }).includes('Sin menciones clasificadas por tópico en este periodo.'));
});

test('interpretation: rótulo «últimos 7 días», composición con la semana previa, nivel y metodología en el pie', () => {
  const html = renderDailyReportHtml(FULL);
  assert.ok(html.includes('>últimos 7 días</td>'));
  assert.ok(html.includes('83% de las menciones son comentarios de usuarios en publicaciones de redes de la agencia · 7 días previos: 40%'));
  // El nivel a 14 y 28 días va junto a las cifras; el que pasa el umbral, en rojo.
  assert.ok(html.includes('Nivel de negatividad: <strong style="color:#121212;">18%</strong> en 14 días, <strong style="color:#9B1C12;">33%</strong> en 28 días · umbral 30%'));
  assert.ok(html.indexOf('Nivel de negatividad') > html.indexOf('LA SEMANA EN CIFRAS'));
  // Con metodología, la nota del tipo se queda en su primera oración y sigue la metodología.
  assert.ok(html.includes('Recibes el reporte diario cada mañana con la conversación de los últimos 7 días. Las cifras cuentan menciones pertinentes'));
  assert.ok(html.includes('reacción tardía'));
  assert.ok(html.includes('30 menciones'));
  assert.ok(html.includes('El nivel de negatividad es el % de menciones negativas'));
});

test('la composición solo se avisa cuando pesa (5 % o más en alguna de las dos semanas)', () => {
  const with_ = (composition: { weekPct: number; prevWeekPct: number | null } | null) => renderDailyReportHtml({ ...BASE, interpretation: { composition } });
  const sinPrev = with_({ weekPct: 10, prevWeekPct: null });
  assert.ok(sinPrev.includes('10% de las menciones son comentarios'));
  assert.ok(!sinPrev.includes('7 días previos:'));
  assert.ok(!with_(null).includes('de las menciones son comentarios'));
  assert.ok(!with_({ weekPct: 3, prevWeekPct: 2 }).includes('de las menciones son comentarios'));
  assert.ok(with_({ weekPct: 3, prevWeekPct: 8 }).includes('3% de las menciones son comentarios de usuarios en publicaciones de redes de la agencia · 7 días previos: 8%'));
});

test('editorial: el orden es titular, bajada, foto, hecho, contexto, también ayer, atención, asuntos, lo que se dijo, cifras', () => {
  // Desde el papel: la bajada también va, oculta, en la vista previa del inbox.
  const html = renderDailyReportHtml(FULL).split('<!-- CABECERA -->')[1];
  const marks = [
    '<h1',
    'La mayoría fueron preguntas sobre los requisitos del programa.',
    'https://example.com/foto.jpg',
    'Los comentarios siguieron llegando el domingo',
    'EL CONTEXTO.',
    'TAMBIÉN AYER',
    'ATENCIÓN PRIORITARIA SUGERIDA',
    'ISSUE TREE · ASUNTOS ABIERTOS',
    'LO QUE SE DIJO EN LA SEMANA',
    'LA SEMANA EN CIFRAS',
    'Miércoles 28:',
    'ABRIR EL DASHBOARD',
    'Recibes el reporte diario cada mañana',
  ];
  const at = marks.map((m) => html.indexOf(m));
  at.forEach((i, k) => assert.ok(i >= 0, `falta «${marks[k]}»`));
  for (let k = 1; k < at.length; k++) assert.ok(at[k] > at[k - 1], `«${marks[k]}» debe ir después de «${marks[k - 1]}»`);
});

test('editorial: bajada, contexto, atención, tema y punto abierto de cada asunto, y días pico', () => {
  const html = renderDailyReportHtml(FULL);
  assert.match(html, /<p class="deck"[^>]*>La mayoría fueron preguntas sobre los requisitos del programa\.<\/p>/);
  assert.ok(html.includes('El programa se había anunciado el lunes 26 en la página de la agencia.'));
  assert.ok(html.includes('Tener a mano la lista de requisitos y la fecha límite.'));
  // «Tema: punto abierto» → el tema como titular del asunto y el punto debajo, con sus líneas de dato.
  assert.ok(html.includes('>Programa de pymes</div>'));
  assert.ok(html.includes('Requisitos y fecha límite'));
  assert.ok(html.includes('13 días abierto · desde el 20 oct'));
  assert.ok(html.includes('sube · 40 en 7 días · 12 en los 7 previos · 10% negativas'));
  assert.ok(html.includes('6 de cada 100 menciones de los 7 días pertenecen a un asunto identificado'));
  assert.ok(html.includes('<strong>Miércoles 28:</strong> la agencia responde las preguntas más repetidas.'));
  // La foto lleva su pie y el titular como texto alternativo.
  assert.ok(html.includes('alt="Comentarios a una publicación del lunes 26 dominaron el domingo"'));
  assert.ok(html.includes('Foto: ejemplo.com · 1 nov'));
});

test('viñetas del día: con titular van de a dos en «También ayer»; una impar al final ocupa el ancho', () => {
  const html = renderDailyReportHtml(FULL);
  assert.ok(html.includes('TAMBIÉN AYER'));
  assert.ok(!html.includes('PARA RESALTAR'));
  assert.ok(html.includes('>Un usuario pidió la dirección de la oficina</div>'));
  assert.ok(html.includes('Lo hizo en un comentario a la publicación.'));
  // Lado a lado (en el teléfono se apilan).
  assert.equal((html.match(/class="stack stack-gap"/g) ?? []).length, 1);
  const tres = renderDailyReportHtml({
    ...FULL,
    dailySummary: { ...FULL.dailySummary, highlights: [...(FULL.dailySummary.highlights ?? []), '<strong>Tercer hecho del día</strong> Con su texto.'] },
  });
  assert.ok(tres.includes('>Tercer hecho del día</div>'));
  assert.equal((tres.match(/class="stack stack-gap"/g) ?? []).length, 1);
});

test('asuntos abiertos: sin filete tras el recuadro de atención; con el suyo si no hay atención', () => {
  const con = renderDailyReportHtml(FULL);
  assert.ok(!head(con, 'ISSUE TREE · ASUNTOS ABIERTOS').includes('border-top'));
  const sin = renderDailyReportHtml({ ...FULL, interpretation: { ...FULL.interpretation, editorial: { ...FULL.interpretation?.editorial, attention: '' } } });
  assert.ok(!sin.includes('ATENCIÓN PRIORITARIA'));
  assert.ok(head(sin, 'ISSUE TREE · ASUNTOS ABIERTOS').includes('border-top:1px solid'));
  // Sin el texto del motor para un asunto, se usa el nombre que trae el asunto.
  const sinTitulos = renderDailyReportHtml({ ...FULL, interpretation: { ...FULL.interpretation, editorial: { ...FULL.interpretation?.editorial, issueTitles: null } } });
  assert.ok(sinTitulos.includes('>Programa de pymes</div>'));
  assert.ok(!sinTitulos.includes('Requisitos y fecha límite'));
});

test('editorial vacío o ausente: los bloques no se emiten y el correo se lee igual', () => {
  const html = renderDailyReportHtml({
    ...FULL,
    heroImage: null,
    interpretation: { ...FULL.interpretation, openIssues: null, sustainedLevel: null, editorial: { deck: ' ', context: '', attention: null, issueTitles: [], peaks: [] } },
  });
  for (const absent of ['class="deck"', 'EL CONTEXTO', 'ATENCIÓN PRIORITARIA', 'ASUNTOS ABIERTOS', 'Nivel de negatividad', '<img']) {
    assert.ok(!html.includes(absent), `no debe traer «${absent}»`);
  }
  assert.ok(html.includes('TAMBIÉN AYER'));
  assert.ok(html.includes('LA SEMANA EN CIFRAS'));
  // Sin titular, el correo abre con el periodo.
  assert.equal(h1(renderDailyReportHtml({ ...BASE, dailySummary: { ...BASE.dailySummary, headline: undefined } })), 'Conversación pública, 26 oct – 1 nov 2026');
});

test('franja de edición y marca: Radar by Citizen Echo · Diario · agencia · fecha', () => {
  const cells = (html: string) => Array.from(html.matchAll(/<td class="meta-c"[^>]*>([^<]*)<\/td>/g), (m) => m[1]);
  // Sin `issueDateLabel`: el día de `updatedAtLabel` con el año del periodo.
  assert.deepEqual(cells(renderDailyReportHtml(BASE)), ['DIARIO', 'AGENCIA DE PRUEBA', '2 NOV 2026']);
  assert.deepEqual(cells(renderDailyReportHtml(FULL)), ['DIARIO', 'AGENCIA DE PRUEBA', 'LUNES 2 NOV 2026']);
  const html = renderDailyReportHtml(BASE);
  assert.ok(html.includes('<title>Radar by Citizen Echo · Diario · AP · 26 oct – 1 nov 2026</title>'));
  assert.ok(html.includes('>Radar</div>'));
  assert.ok(html.includes('>by Citizen Echo</div>'));
  assert.ok(html.includes('Radar by Citizen Echo · Diario.'));
  assert.ok(!/\bECO\b/.test(html));
});

test('vista previa del inbox: la bajada; sin ella, las cifras que cambiaron', () => {
  assert.equal(dailyPreheader(FULL), 'La mayoría fueron preguntas sobre los requisitos del programa.');
  assert.equal(dailyPreheader(BASE), '699 menciones en 7 días · negativo 58 (+21%) · riesgo de crisis 12% (−3 pts)');
});

test('preheader con deltas de base mínima: sin porcentaje cuando la base previa es chica', () => {
  // El lambda (agentic) pasa deltas absolutos cuando la base previa < 30.
  const withMinBase: DailyReportRenderData = {
    ...BASE,
    totals: { ...BASE.totals, negative: 20 },
    deltaDisplay: { ...BASE.deltaDisplay!, negative: formatDelta(20, 6, { kind: 'absolute', decimals: 0 }) },
  };
  const pre = dailyPreheader(withMinBase);
  assert.match(pre, /negativo 20 \(\+14\)/);
  assert.ok(!/negativo 20 \([^)]*%/.test(pre));
  // En la franja de cifras, la diferencia va en palabras: «14 más».
  assert.ok(renderDailyReportHtml(withMinBase).includes('>14 más</span>'));
});

test('nota de metodología: sin vetados ni cifras salvo la base mínima', () => {
  const note = buildDailyMethodologyNote({ periodLabel: '26 oct – 1 nov 2026', dayLabel: 'domingo 1 de noviembre', minDeltaBase: 30 });
  assert.ok(note.includes('26 oct – 1 nov 2026'));
  assert.ok(note.includes('domingo 1 de noviembre'));
  assert.ok(note.includes('Instagram'));
  assert.deepEqual(findVetoed(note), []);
  // Las únicas cifras: la ventana, los «2 días» de la reacción tardía, los 7 días y la base mínima.
  const digits = note.replace('26 oct – 1 nov 2026', '').replace('domingo 1 de noviembre', '').match(/\d+/g) ?? [];
  assert.deepEqual([...new Set(digits)].sort(), ['2', '30', '7']);
});
