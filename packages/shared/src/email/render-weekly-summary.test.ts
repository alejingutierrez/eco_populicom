/**
 * Render del correo semanal en el cromo «Primera plana» (dic 2026): el camino
 * legacy (sin `interpretation`) y lo que añaden el motor y sus textos
 * editoriales. Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/email/render-weekly-summary.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildWeeklyMethodologyNote, renderWeeklySummaryHtml, weeklyPreheader, type WeeklySummaryRenderData } from './render-weekly-summary';
import { formatDelta, formatMetric } from '../format/metrics-display';
import { findVetoed } from '../composer/vetoed';
import type { OpenIssuesResult } from '../narratives/open-issues';

const totals = { negative: 58, neutral: 502, positive: 139, total: 699 };
const prevTotals = { negative: 48, neutral: 478, positive: 9, total: 535 };

const BASE: WeeklySummaryRenderData = {
  agencyName: 'Agencia de Prueba',
  agencyShortName: 'AP',
  agencyKicker: 'AP · Agencia de Prueba',
  weekLabel: '23 – 29 oct 2026',
  prevWeekLabel: '16 – 22 oct 2026',
  updatedAtLabel: '30 oct, 3:00 p.m. AST',
  totals,
  prevTotals,
  totalDelta: formatDelta(totals.total, prevTotals.total, { kind: 'percent', decimals: 0 }),
  sentimentDelta: {
    negative: formatDelta(totals.negative, prevTotals.negative, { kind: 'percent', decimals: 0, invert: true }),
    neutral: formatDelta(totals.neutral, prevTotals.neutral, { kind: 'percent', decimals: 0 }),
    positive: formatDelta(totals.positive, prevTotals.positive, { kind: 'percent', decimals: 0 }),
  },
  metrics: {
    crisis: { display: formatMetric('crisis', 0.12), delta: formatDelta(12, 15, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true }) },
    bhi: { display: formatMetric('bhi', 0.6), delta: formatDelta(6.4, 6.1, { kind: 'absolute', decimals: 1, suffix: '' }) },
    nss: { display: formatMetric('nss', 11.5), delta: formatDelta(11.5, 9, { kind: 'absolute', decimals: 1 }) },
    polarization: { display: formatMetric('polarization', 21), delta: formatDelta(21, 25, { kind: 'absolute', decimals: 0, suffix: ' pts' }) },
  },
  dailyCompare: [
    { label: 'vie 23', cur: 100, prev: 80 },
    { label: 'sáb 24', cur: 60, prev: 70 },
    { label: 'dom 25', cur: 50, prev: 40 },
    { label: 'lun 26', cur: 150, prev: 90 },
    { label: 'mar 27', cur: 120, prev: 85 },
    { label: 'mié 28', cur: 119, prev: 90 },
    { label: 'jue 29', cur: 100, prev: 80 },
  ],
  weeklyHeadline: 'La agencia presentó su programa de pymes y usuarios preguntaron por los requisitos',
  weeklySummary: 'La semana tuvo <strong>699 menciones</strong>.',
  highlights: ['Un usuario preguntó por la fecha límite.'],
  topicsCompare: [
    { topic: 'Desarrollo Empresarial', cur: 400, prev: 300, delta: formatDelta(400, 300, { kind: 'percent', decimals: 0 }), negShare: 5 },
    { topic: 'Manufactura', cur: 12, prev: 0, delta: formatDelta(12, 0, { kind: 'percent', decimals: 0 }), negShare: 25 },
  ],
  goneTopics: [{ topic: 'Turismo', prev: 9 }],
  topMentions: [
    { sourceLabel: 'Facebook', title: null, snippet: 'Excelente iniciativa.', url: 'https://example.com/p/1', engagementLabel: '40 interacciones', publishedAtLabel: '26 oct', tone: 'positive' },
  ],
  dashboardUrl: 'https://citizenecho.com/overview?agency=ap',
};

const ISSUES = {
  agency: { slug: 'ap', name: 'Agencia de Prueba', short: 'la agencia', article: 'la' },
  asOf: '2026-10-29',
  windows: { week: { from: '2026-10-23', to: '2026-10-29' }, prevWeek: { from: '2026-10-16', to: '2026-10-22' } },
  issues: [{
    id: 'a', name: 'Programa de pymes', lead: null, narrativeIds: ['a'], week: 40, prevWeek: 12, negWeek: 4, posWeek: 10, negPct: 10,
    openSince: '2026-10-20', firstEverDay: '2026-10-20', daysOpen: 10, reopened: false, lastDay: '2026-10-29', stage: 'rising',
    voice: null, voices: 6, score: 44,
  }],
  openCount: 1,
  coverage: { weekTotal: 699, inIssues: 40, pct: 6 },
  thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
} as OpenIssuesResult;

/** El motor completo: viñetas con titular, comparación, lo que se dijo, composición, asuntos y textos editoriales. */
const FULL: WeeklySummaryRenderData = {
  ...BASE,
  heroImage: { url: 'https://example.com/foto.jpg', caption: 'Foto: ejemplo.com · 26 oct' },
  highlights: ['<strong>De la consulta al trámite</strong> La semana anterior giró en torno al anuncio; esta, a los requisitos.'],
  interpretation: {
    windowLabel: BASE.weekLabel,
    prevWindowLabel: BASE.prevWeekLabel,
    weekHighlights: [
      '<strong>La agencia publicó el programa</strong> Lo anunció el lunes 26 en su página.',
      '<strong>Usuarios pidieron los requisitos</strong> Las preguntas llegaron como comentarios a esa publicación.',
    ],
    insights: { negative: ['Un usuario criticó la demora.'], neutral: [], positive: ['Varios usuarios felicitaron el programa.'] },
    composition: { weekPct: 82.8, prevWeekPct: 40.2 },
    methodologyNote: buildWeeklyMethodologyNote({ weekLabel: BASE.weekLabel, prevWeekLabel: BASE.prevWeekLabel, minDeltaBase: 30 }),
    openIssues: ISSUES,
    editorial: {
      deck: 'El anuncio del lunes abrió una semana de preguntas sobre quién puede solicitar.',
      context: 'El programa se había adelantado en la conferencia del 20 de octubre.',
      attention: 'Tener a mano la lista de requisitos y la fecha límite.',
      issueTitles: ['Programa de pymes: requisitos y fecha límite'],
      peaks: ['Lunes 26: la agencia publica el programa'],
    },
  },
};

/**
 * Huella del HTML legacy (sin `interpretation`) sobre este fixture, con el
 * cromo «Primera plana». Si cambia, el correo legacy cambió: un cambio
 * intencional del diseño —también del kit `frontpage`— debe actualizar la
 * huella en el mismo PR.
 */
const LEGACY_SHA256 = '58a60691906112d8247efd3f5df6575e16f04bff21170bab64bbdd6c00aea00d';

test('legacy: sin interpretation el HTML no cambia (huella)', () => {
  const html = renderWeeklySummaryHtml(BASE);
  assert.equal(createHash('sha256').update(html).digest('hex'), LEGACY_SHA256);
});

test('legacy: titular, párrafo, «Qué cambió», cifras y lo más resonante; sin los bloques del motor', () => {
  const html = renderWeeklySummaryHtml(BASE);
  assert.ok(html.includes('>LA SEMANA</div>'));
  assert.match(html, /<h1[^>]*>La agencia presentó su programa de pymes y usuarios preguntaron por los requisitos<\/h1>/);
  assert.ok(html.includes('La semana tuvo <strong>699 menciones</strong>.'));
  assert.ok(html.includes('QUÉ CAMBIÓ FRENTE A LA SEMANA ANTERIOR'));
  assert.ok(html.includes('Un usuario preguntó por la fecha límite.'));
  assert.ok(html.includes('LA SEMANA EN CIFRAS'));
  assert.ok(html.includes('contra 16 – 22 oct 2026'));
  assert.ok(html.includes('LO MÁS RESONANTE'));
  assert.ok(html.includes('ABRIR LA SEMANA EN EL DASHBOARD'));
  for (const absent of ['TAMBIÉN ESTA SEMANA', 'PARA RESALTAR', 'ATENCIÓN PRIORITARIA', 'ASUNTOS ABIERTOS', 'LO QUE SE DIJO', 'EL CONTEXTO', 'Nivel de negatividad', 'comentarios de usuarios en publicaciones', 'reacción tardía']) {
    assert.ok(!html.includes(absent), `no debe traer «${absent}»`);
  }
  // Sin nota de metodología, el pie lleva la nota completa del tipo.
  assert.ok(html.includes('Recibes el reporte semanal los viernes con la comparación de la semana vs la anterior. Los conteos cubren'));
});

test('sin titular, el correo abre con «Semana del …»', () => {
  const html = renderWeeklySummaryHtml({ ...BASE, weeklyHeadline: undefined });
  assert.match(html, /<h1[^>]*>Semana del 23 – 29 oct 2026<\/h1>/);
});

test('el orden: titular, bajada, foto, párrafo, hechos, atención, asuntos, qué cambió, lo que se dijo, cifras y acción', () => {
  // Desde el papel: la bajada también va, oculta, en la vista previa del inbox.
  const html = renderWeeklySummaryHtml(FULL).split('<!-- CABECERA -->')[1];
  const marks = [
    '<h1',
    'El anuncio del lunes abrió una semana',
    'https://example.com/foto.jpg',
    'La semana tuvo <strong>699 menciones</strong>.',
    'EL CONTEXTO.',
    'TAMBIÉN ESTA SEMANA',
    'ATENCIÓN PRIORITARIA SUGERIDA',
    'ISSUE TREE · ASUNTOS ABIERTOS',
    'QUÉ CAMBIÓ FRENTE A LA SEMANA ANTERIOR',
    'LO QUE SE DIJO EN LA SEMANA',
    'LA SEMANA EN CIFRAS',
    'Menciones por día',
    'Lunes 26:',
    '>Tópico</td>',
    'LO MÁS RESONANTE',
    'ABRIR LA SEMANA EN EL DASHBOARD',
    'Recibes el reporte semanal los viernes',
  ];
  const at = marks.map((m) => html.indexOf(m));
  at.forEach((i, k) => assert.ok(i >= 0, `falta «${marks[k]}»`));
  for (let k = 1; k < at.length; k++) assert.ok(at[k] > at[k - 1], `«${marks[k]}» debe ir después de «${marks[k - 1]}»`);
});

test('viñetas de la semana: con titular van en «También esta semana»; sin titular, en «Para resaltar»', () => {
  const titled = renderWeeklySummaryHtml(FULL);
  assert.ok(titled.includes('TAMBIÉN ESTA SEMANA'));
  assert.ok(titled.includes('>La agencia publicó el programa</div>'));
  assert.ok(titled.includes('Lo anunció el lunes 26 en su página.'));
  // De a dos, lado a lado (en el teléfono se apilan).
  assert.ok(titled.includes('class="stack stack-gap"'));

  const plain = renderWeeklySummaryHtml({
    ...FULL,
    interpretation: { ...FULL.interpretation, weekHighlights: ['La agencia publicó el programa el lunes 26.', 'Un usuario preguntó por los requisitos.'] },
  });
  assert.ok(plain.includes('PARA RESALTAR'));
  assert.ok(!plain.includes('TAMBIÉN ESTA SEMANA'));
  assert.ok(plain.includes('Un usuario preguntó por los requisitos.'));
});

test('«Qué cambió»: el titular de cada ítem sale del <strong> inicial; el énfasis del texto legacy no se parte', () => {
  const html = renderWeeklySummaryHtml(FULL);
  assert.ok(html.includes('>De la consulta al trámite</div>'));
  assert.ok(html.includes('La semana anterior giró en torno al anuncio; esta, a los requisitos.'));

  // Texto legacy: «<strong>Tópico</strong> verbo…» es énfasis sobre el sujeto, no un titular.
  const legacy = renderWeeklySummaryHtml({ ...BASE, highlights: ['<strong>Incentivos Económicos</strong> pasó a ser el segundo tópico de la semana.'] });
  assert.ok(legacy.includes('<strong>Incentivos Económicos</strong> pasó a ser el segundo tópico de la semana.'));
  assert.ok(!legacy.includes('>Incentivos Económicos</div>'));
});

test('interpretation: composición, lo que se dijo y la metodología en el pie', () => {
  const html = renderWeeklySummaryHtml(FULL);
  assert.ok(html.includes('83% de las menciones de la semana son comentarios de usuarios en publicaciones de redes de la agencia · semana anterior: 40%'));
  assert.ok(html.includes('LO QUE SE DIJO EN LA SEMANA'));
  assert.ok(html.includes('CRÍTICO'));
  assert.ok(html.includes('Un usuario criticó la demora.'));
  assert.ok(html.includes('FAVORABLE'));
  assert.ok(html.includes('Varios usuarios felicitaron el programa.'));
  // Con metodología, la nota del tipo se queda en su primera oración y sigue la metodología.
  assert.ok(html.includes('Recibes el reporte semanal los viernes con la comparación de la semana vs la anterior. Las cifras de menciones y sentimiento cuentan'));
  assert.ok(html.includes('reacción tardía'));
  assert.ok(html.includes('Un asunto abierto agrupa las historias del mismo caso'));
});

test('la composición solo se avisa cuando pesa; sin insights no hay «Lo que se dijo»', () => {
  const with_ = (composition: { weekPct: number; prevWeekPct: number | null } | null) =>
    renderWeeklySummaryHtml({ ...BASE, interpretation: { composition, insights: { negative: [], neutral: [], positive: [] } } });
  assert.ok(!with_(null).includes('comentarios de usuarios en publicaciones'));
  assert.ok(!with_({ weekPct: 3, prevWeekPct: 2 }).includes('comentarios de usuarios en publicaciones'));
  assert.ok(with_({ weekPct: 3, prevWeekPct: 8 }).includes('3% de las menciones de la semana son comentarios de usuarios en publicaciones de redes de la agencia · semana anterior: 8%'));
  const sinPrev = with_({ weekPct: 10, prevWeekPct: null });
  assert.ok(sinPrev.includes('10% de las menciones de la semana son comentarios'));
  assert.ok(!sinPrev.includes('semana anterior:'));
  assert.ok(!sinPrev.includes('LO QUE SE DIJO'));
});

test('editorial: bajada, contexto, atención, nombre de cada asunto y días pico', () => {
  const html = renderWeeklySummaryHtml(FULL);
  assert.match(html, /<p class="deck"[^>]*>El anuncio del lunes abrió una semana de preguntas sobre quién puede solicitar\.<\/p>/);
  assert.ok(html.includes('El programa se había adelantado en la conferencia del 20 de octubre.'));
  assert.ok(html.includes('Tener a mano la lista de requisitos y la fecha límite.'));
  // El asunto lleva el tema y el punto abierto del motor, y sus líneas de dato.
  assert.ok(html.includes('>Programa de pymes</div>'));
  assert.ok(html.includes('Requisitos y fecha límite'));
  assert.ok(html.includes('10 días abierto'));
  assert.ok(html.includes('<strong>Lunes 26:</strong> la agencia publica el programa.'));
  // La foto lleva su pie y el titular como texto alternativo.
  assert.ok(html.includes('alt="La agencia presentó su programa de pymes y usuarios preguntaron por los requisitos"'));
  assert.ok(html.includes('Foto: ejemplo.com · 26 oct'));
});

test('editorial vacío o ausente: los bloques no se emiten y el correo se lee igual', () => {
  const html = renderWeeklySummaryHtml({
    ...FULL,
    heroImage: null,
    interpretation: { ...FULL.interpretation, openIssues: null, editorial: { deck: ' ', context: '', attention: null, issueTitles: [], peaks: [] } },
  });
  for (const absent of ['class="deck"', 'EL CONTEXTO', 'ATENCIÓN PRIORITARIA', 'ASUNTOS ABIERTOS', '<img']) {
    assert.ok(!html.includes(absent), `no debe traer «${absent}»`);
  }
  assert.ok(html.includes('TAMBIÉN ESTA SEMANA'));
  assert.ok(html.includes('LA SEMANA EN CIFRAS'));
});

test('tras el recuadro de atención, la cabeza siguiente va sin filete', () => {
  const head = (html: string, label: string) => {
    const i = html.indexOf(label);
    return html.slice(html.lastIndexOf('<td', i), i);
  };
  // Con atención y asuntos: la cabeza de asuntos va sin filete; «Qué cambió» lo recupera.
  const full = renderWeeklySummaryHtml(FULL);
  assert.ok(!head(full, 'ISSUE TREE · ASUNTOS ABIERTOS').includes('border-top'));
  assert.ok(head(full, 'QUÉ CAMBIÓ FRENTE A LA SEMANA ANTERIOR').includes('border-top:1px solid'));
  // Con atención y sin asuntos: es «Qué cambió» la que va sin filete.
  const sinAsuntos = renderWeeklySummaryHtml({ ...FULL, interpretation: { ...FULL.interpretation, openIssues: null } });
  assert.ok(!head(sinAsuntos, 'QUÉ CAMBIÓ FRENTE A LA SEMANA ANTERIOR').includes('border-top'));
  // Sin atención: asuntos con su filete.
  const sinAtencion = renderWeeklySummaryHtml({ ...FULL, interpretation: { ...FULL.interpretation, editorial: { ...FULL.interpretation?.editorial, attention: '' } } });
  assert.ok(head(sinAtencion, 'ISSUE TREE · ASUNTOS ABIERTOS').includes('border-top:1px solid'));
});

test('cifras: las cuatro lecturas, el « / 10» aparte y la polarización en verde cuando baja', () => {
  const html = renderWeeklySummaryHtml(BASE);
  for (const label of ['Indicador de crisis', 'Sentimiento neto', 'Salud de marca', 'Polarización']) assert.ok(html.includes(`>${label}</div>`), label);
  // «6.4 / 10» → la cifra grande y el sufijo chico.
  assert.match(html, />6\.4<span[^>]*> \/ 10<\/span>/);
  assert.ok(html.includes('↓ 3 puntos'));
  // La polarización bajó 4 puntos: el lambda arma ese delta sin invertir el tono (saldría en rojo).
  assert.match(html, /color:#17693F;white-space:nowrap;">↓ 4 puntos</);
  // Sin métricas (bundle viejo), no hay franja y la tabla sigue.
  const sin = renderWeeklySummaryHtml({ ...BASE, metrics: undefined });
  assert.ok(!sin.includes('>Indicador de crisis</div>'));
  assert.ok(sin.includes('>Menciones</td>'));
});

test('semana contra semana: esta, anterior y cambio; el total y el neutral en gris', () => {
  const html = renderWeeklySummaryHtml(BASE);
  for (const h of ['Esta semana', 'Anterior', 'Cambio']) assert.ok(html.includes(`>${h}</td>`), h);
  assert.ok(html.includes('<strong style="color:#121212;">699</strong>'));
  assert.ok(html.includes('· 8%'));
  // Total +31 % y neutral +5 %: gris, sin negrita. Negativas +21 %: rojo. Positivas (de 9): «nuevo» no aplica, +1444 %.
  assert.match(html, /font-weight:400;color:#5F6368;white-space:nowrap;">↑ 31%</);
  assert.match(html, /font-weight:400;color:#5F6368;white-space:nowrap;">↑ 5%</);
  assert.match(html, /font-weight:700;color:#9B1C12;white-space:nowrap;">↑ 21%</);
  assert.match(html, /font-weight:700;color:#17693F;white-space:nowrap;">↑ 1444%</);
});

test('tópicos: un tópico nuevo dice «nuevo», «Anterior» se oculta en el teléfono y los que salieron van al pie', () => {
  const html = renderWeeklySummaryHtml({
    ...BASE,
    topicsCompare: [...BASE.topicsCompare, { topic: 'Quejas', cur: 20, prev: 30, delta: formatDelta(20, 30, { kind: 'percent', decimals: 0 }), negShare: 60 }],
  });
  assert.match(html, />nuevo<\/span>/);
  assert.ok(!html.includes('nuevo más'));
  assert.match(html, /<td class="hide-m"[^>]*>Anterior<\/td>/);
  // La mitad o más del tópico en negativo: en rojo.
  assert.ok(html.includes('<strong style="color:#9B1C12;">60%</strong>'));
  assert.ok(html.includes('Salieron de la conversación: <strong style="color:#121212;">Turismo</strong> (9 la semana anterior).'));
  // Sin tópicos: una nota, sin tabla.
  const sin = renderWeeklySummaryHtml({ ...BASE, topicsCompare: [], goneTopics: [] });
  assert.ok(sin.includes('Sin menciones clasificadas por tópico en la semana.'));
  assert.ok(!sin.includes('>Tópico</td>'));
});

test('ritmo diario y lo más resonante: bloques opcionales', () => {
  const html = renderWeeklySummaryHtml(BASE);
  assert.ok(html.includes('Menciones por día'));
  assert.ok(html.includes('Esta semana'));
  assert.ok(html.includes('aria-label="Menciones por día, esta semana y la anterior: vie 23: 100 (antes 80);'));
  assert.ok(html.includes('<strong style="color:#121212;">40</strong> interacciones'));
  assert.ok(html.includes('positivo</span>'));
  assert.ok(html.includes('href="https://example.com/p/1"'));

  const sin = renderWeeklySummaryHtml({ ...BASE, dailyCompare: [], topMentions: [], dashboardUrl: null });
  assert.ok(!sin.includes('Menciones por día'));
  assert.ok(!sin.includes('LO MÁS RESONANTE'));
  assert.ok(!sin.includes('ABRIR LA SEMANA EN EL DASHBOARD'));
});

test('lo que viene de los datos se escapa', () => {
  const html = renderWeeklySummaryHtml({
    ...BASE,
    agencyName: 'Agencia <b>X</b> & Co',
    weeklyHeadline: 'Titular <script>x</script>',
    topicsCompare: [{ topic: 'A <i>B</i>', cur: 5, prev: 5, delta: formatDelta(5, 5, { kind: 'percent', decimals: 0 }), negShare: 0 }],
    goneTopics: [{ topic: 'C <u>D</u>', prev: 3 }],
    topMentions: [{ sourceLabel: 'Fuente <x>', title: 'Título <y>', snippet: 'Texto <z> & más', url: 'https://example.com/?a=1&b="2"', engagementLabel: '5 interacciones', publishedAtLabel: '26 oct', tone: 'neutral', imageUrl: 'https://example.com/i.jpg?x="1"' }],
  });
  assert.ok(html.includes('AGENCIA &lt;B&gt;X&lt;/B&gt; &amp; CO'));
  assert.ok(html.includes('Titular &lt;script&gt;x&lt;/script&gt;'));
  assert.ok(html.includes('A &lt;i&gt;B&lt;/i&gt;'));
  assert.ok(html.includes('C &lt;u&gt;D&lt;/u&gt;'));
  assert.ok(html.includes('Fuente &lt;x&gt;'));
  assert.ok(html.includes('Título &lt;y&gt;'));
  assert.ok(html.includes('Texto &lt;z&gt; &amp; más'));
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=&quot;2&quot;"'));
  assert.ok(html.includes('src="https://example.com/i.jpg?x=&quot;1&quot;"'));
  assert.ok(!html.includes('<script>x'));
});

test('marca y franja de edición: Radar by Citizen Echo · Semanal · agencia · semana', () => {
  const html = renderWeeklySummaryHtml(BASE);
  assert.ok(html.includes('<title>Radar by Citizen Echo · Semanal · AP · 23 – 29 oct 2026</title>'));
  assert.ok(html.includes('>SEMANAL</td>'));
  assert.ok(html.includes('AGENCIA DE PRUEBA'));
  assert.ok(html.includes('>23 – 29 OCT 2026</td>'));
  assert.ok(!html.includes('ECO Radar'));
  assert.ok(!/\bECO\b/.test(html.replace(/<style>[\s\S]*?<\/style>/, '')));
});

test('robustez de correo: sin flex ni grid ni position, sin text-transform y toda imagen con ancho y alt', () => {
  const html = renderWeeklySummaryHtml({ ...FULL, topMentions: [{ ...BASE.topMentions![0], imageUrl: 'https://example.com/t.jpg' }] });
  const body = html.slice(html.indexOf('<body'));
  for (const banned of ['display:flex', 'display:grid', 'position:absolute', 'position:relative', 'text-transform']) {
    assert.ok(!body.includes(banned), `no debe usar ${banned}`);
  }
  const imgs = body.match(/<img[^>]*>/g) ?? [];
  assert.equal(imgs.length, 2);
  for (const img of imgs) {
    assert.match(img, / width="\d+"/);
    assert.match(img, / alt="[^"]*"/);
  }
  // Toda celda con color de fondo lleva también bgcolor (Outlook).
  for (const td of body.match(/<td[^>]*background-color:#[0-9A-Fa-f]{6}[^>]*>/g) ?? []) assert.match(td, /bgcolor="#[0-9A-Fa-f]{6}"/);
});

test('vista previa del inbox: la bajada; sin ella, las cifras', () => {
  assert.equal(weeklyPreheader(FULL), 'El anuncio del lunes abrió una semana de preguntas sobre quién puede solicitar.');
  assert.ok(weeklyPreheader(BASE).startsWith('699 menciones vs 535 (+31%) · negativo +21% · riesgo de crisis 12%'));
  // Con base mínima el delta absoluto entra igual.
  const p = weeklyPreheader({ ...BASE, totalDelta: formatDelta(40, 12, { kind: 'absolute', decimals: 0 }) });
  assert.ok(p.startsWith('699 menciones vs 535 (+28)'));
});

test('nota de metodología: sin vetados ni cifras salvo las ventanas y la base mínima', () => {
  const note = buildWeeklyMethodologyNote({ weekLabel: BASE.weekLabel, prevWeekLabel: BASE.prevWeekLabel, minDeltaBase: 30 });
  assert.ok(note.includes('23 – 29 oct 2026'));
  assert.ok(note.includes('16 – 22 oct 2026'));
  assert.deepEqual((note.match(/\d+/g) ?? []).filter((n) => !['23', '29', '16', '22', '2026', '30', '2'].includes(n)), []);
  assert.deepEqual(findVetoed(note), []);
});
