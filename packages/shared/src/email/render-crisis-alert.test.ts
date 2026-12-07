/**
 * Correo de crisis en el cromo «Primera plana» (dic 2026): primer aviso,
 * reaviso con contexto de episodio (COR-02), aviso por un día ya cerrado y
 * correo de cierre.
 *   node_modules/.bin/tsx --test packages/shared/src/email/render-crisis-alert.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  crisisCloseReason,
  renderCrisisAlertHtml,
  renderCrisisCloseHtml,
  type CrisisAlertRenderData,
  type CrisisCloseRenderData,
} from './render-crisis-alert';
import { buildCrisisEditorialPrompt, type CrisisEditorialInputs } from '../prompts/crisis-editorial';

const BASE: CrisisAlertRenderData = {
  agencyName: 'Agencia de Prueba',
  agencyShortName: 'AP',
  detectedAtLabel: '19 nov · 2:05 p.m. AST',
  triggerDayLabel: '19 nov',
  band: 'ALERTA',
  metrics: { crisisRiskScore: 0.606, crisisRiskScore24hAgo: 0.524, crisisSeverity: 0.7, volumeVsAvg7Pct: 40 },
  volume: { totalMentions: 158, negativeCount: 71, negativeShare: 71 / 158, prevDayTotal: 131, prevDayNegative: 60 },
  topNegativeTopics: [],
  topNegativeMunicipalities: [],
  highlightedMentions: [],
  editorial: { headline: 'Titular de prueba', lede: 'Lede.', bodyParagraphsHtml: [], representativeVoices: [], drivers: [], closing: '' },
  dashboardUrl: 'https://citizenecho.com/overview?agency=ap&ver=crisis',
};

const EPISODE: NonNullable<CrisisAlertRenderData['episode']> = {
  alertNumber: 3,
  openedAtLabel: '17 nov, 1:42 p.m.',
  daysOpen: 3,
  previousAtLabel: '18 nov, 2:00 p.m.',
  previous: { dayLabel: '18 nov', score: 0.524, totalMentions: 131, negativeCount: 60 },
  current: { dayLabel: '19 nov', score: 0.606, totalMentions: 158, negativeCount: 71 },
  peak: { score: 0.606, dayLabel: '19 nov' },
};

const h1 = (html: string) => (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) ?? [])[1] ?? '';
const deck = (html: string) => (html.match(/<p class="deck"[^>]*>([\s\S]*?)<\/p>/) ?? [])[1] ?? '';
/** La franja de edición: [etiqueta, agencia, fecha] y el color del filete grueso. */
const strip = (html: string) => {
  const cells = Array.from(html.matchAll(/<td class="meta-c"[^>]*border-bottom:3px solid (#[0-9A-F]{6});[^>]*>([^<]*)<\/td>/g));
  return { rule: cells[0]?.[1], cells: cells.map((c) => c[2].replace(/\u00A0/g, '').trim()) };
};

/** El editorial completo, como lo entrega el modelo. */
const FULL: CrisisAlertRenderData = {
  ...BASE,
  highlightedMentions: [
    { sourceLabel: 'Puerto Rico La Isla', networkLabel: 'Facebook', snippet: 'Miles marchan en Hato Rey.', url: 'https://example.com/p/1', publishedAtLabel: '19 nov, 11:05 a.m.', engagementLabel: '1,726 interacciones', imageUrl: 'https://example.com/t.jpg' },
    { sourceLabel: 'El Vocero', snippet: 'Jubilados piden respuestas.', url: null, publishedAtLabel: '19 nov, 1:15 p.m.' },
  ],
  scoreTrend: [{ label: '17 nov', score: 22 }, { label: '18 nov', score: 52 }, { label: '19 nov', score: 61 }],
  scoreThreshold: 40,
  heroImageUrl: 'https://example.com/foto.jpg',
  heroImageCaption: 'Foto: ejemplo.com · 19 nov',
  editorial: {
    headline: 'Miles marcharon en Hato Rey contra el gobierno',
    lede: 'Más de 30 organizaciones convocaron la marcha.',
    bodyParagraphsHtml: ['Primer párrafo con <strong>énfasis</strong>.', 'Segundo párrafo.'],
    representativeVoices: [
      { quote: 'La gobernadora respondió «hay que ser feliz»', attribution: 'El Vocero · 19 nov', tone: 'negative' },
      { quote: '«Ya venía entre comillas»', attribution: 'Comentario en Facebook · 19 nov', tone: 'neutral' },
    ],
    drivers: [
      { label: 'La convocatoria reunió a más de 30 organizaciones.', description: 'Llamaron a protestar contra el gobierno.' },
      { label: 'La marcha bloqueó el expreso', description: 'Hubo más de 4,000 manifestantes.' },
    ],
    closing: 'Es la primera vez en dos semanas que el indicador cruza el umbral.',
  },
};

test('primer aviso: titular del editorial, la bajada es el lede, y sin bloque de episodio', () => {
  const html = renderCrisisAlertHtml(BASE);
  assert.equal(h1(html), 'Titular de prueba');
  assert.equal(deck(html), 'Lede.');
  assert.ok(html.includes('>DETECCIÓN DE CRISIS · 19 NOV</div>'));
  assert.ok(!html.includes('EPISODIO ABIERTO'));
  assert.ok(!html.includes('REAVISO'));
  assert.ok(html.includes('ABRIR LA VISTA DE CRISIS'));
  assert.ok(html.includes('ver=crisis'));
  assert.ok(html.includes('<title>Radar by Citizen Echo · Alerta · AP · 19 nov</title>'));
});

test('la banda decide la etiqueta y el color de la franja de edición', () => {
  const at = (band: CrisisAlertRenderData['band']) => strip(renderCrisisAlertHtml({ ...BASE, band }));
  // CRISIS y ALERTA en rojo; ELEVADO en ámbar; NORMAL en tinta.
  assert.deepEqual(at('CRISIS'), { rule: '#B42318', cells: ['CRISIS', 'AGENCIA DE PRUEBA', '19 NOV · 2:05 P.M. AST'] });
  assert.deepEqual(at('ALERTA'), { rule: '#B42318', cells: ['ALERTA DE CRISIS', 'AGENCIA DE PRUEBA', '19 NOV · 2:05 P.M. AST'] });
  assert.equal(at('ELEVADO').rule, '#A15C07');
  assert.equal(at('ELEVADO').cells[0], 'RIESGO ELEVADO');
  assert.equal(at('NORMAL').rule, '#121212');
  assert.equal(at('NORMAL').cells[0], 'RIESGO DE CRISIS');
});

test('franja de cifras: indicador en rojo sobre el umbral, negativas «N de M», severidad y velocidad si viene', () => {
  const html = renderCrisisAlertHtml(BASE);
  // 61 % contra un umbral de 40 %: la cifra en rojo y el umbral a la vista.
  assert.match(html, /class="fig-v"[^>]*color:#B42318;[^>]*>61%</);
  assert.ok(html.includes('cruzó el umbral, que es 40%'));
  assert.ok(html.includes('>Menciones negativas</div>'));
  assert.match(html, /class="fig-v"[^>]*>71</);
  assert.ok(html.includes('45% de las 158 del día'));
  assert.match(html, /class="fig-v"[^>]*>70%</);
  assert.ok(html.includes('negativas, solas y frente a lo usual'));
  assert.match(html, /class="fig-v"[^>]*>\+40%</);
  assert.ok(html.includes('frente al promedio de 7 días'));
  assert.ok(html.includes('Día previo: indicador en <strong style="color:#121212;">52%</strong> · <strong style="color:#121212;">131</strong> menciones, <strong style="color:#121212;">60</strong> negativas'));

  // Bajo el umbral: la cifra va en tinta. Sin velocidad ni bases de comparación: tres cifras y sin nota.
  const bajo = renderCrisisAlertHtml({
    ...BASE,
    band: 'ELEVADO',
    metrics: { crisisRiskScore: 0.31, crisisRiskScore24hAgo: null, crisisSeverity: 0.5, volumeVsAvg7Pct: null },
    volume: { totalMentions: 1, negativeCount: 1, negativeShare: 1, prevDayTotal: null, prevDayNegative: null },
  });
  assert.match(bajo, /class="fig-v"[^>]*color:#121212;[^>]*>31%</);
  assert.ok(bajo.includes('bajo el umbral, que es 40%'));
  assert.ok(bajo.includes('100% de la única del día'));
  assert.ok(!bajo.includes('>Velocidad</div>'));
  assert.ok(!bajo.includes('Día previo'));
});

test('el orden: titular, bajada, foto, cifras, gráfica, motivos, cuerpo, voces, quién lo dice, contexto y acción', () => {
  // Desde el papel: la bajada también va, oculta, en la vista previa del inbox.
  const html = renderCrisisAlertHtml({ ...FULL, attention: 'Tener a mano la posición sobre los reclamos.' }).split('<!-- CABECERA -->')[1];
  const marks = [
    '<h1',
    'Más de 30 organizaciones convocaron la marcha.',
    'https://example.com/foto.jpg',
    '>Indicador de crisis</div>',
    'INDICADOR DE CRISIS · ÚLTIMOS 3 DÍAS',
    'QUÉ LO ESTÁ EMPUJANDO',
    'Primer párrafo con <strong>énfasis</strong>.',
    'ATENCIÓN PRIORITARIA SUGERIDA',
    'VOCES REPRESENTATIVAS',
    'QUIÉN LO ESTÁ DICIENDO',
    'EL CONTEXTO.',
    'ABRIR LA VISTA DE CRISIS',
  ];
  const at = marks.map((m) => html.indexOf(m));
  at.forEach((i, k) => assert.ok(i >= 0, `falta «${marks[k]}»`));
  for (let k = 1; k < at.length; k++) assert.ok(at[k] > at[k - 1], `«${marks[k]}» debe ir después de «${marks[k - 1]}»`);
});

test('motivos con su titular, cuerpo, voces como cita y contexto', () => {
  const html = renderCrisisAlertHtml(FULL);
  // El rótulo del motivo es el titular (sin su punto final) y la descripción, el texto.
  assert.ok(html.includes('>La convocatoria reunió a más de 30 organizaciones</div>'));
  assert.ok(html.includes('Llamaron a protestar contra el gobierno.'));
  assert.ok(html.includes('Segundo párrafo.'));
  // Las comillas de dentro se respetan; las que envuelven todo el texto no se duplican.
  assert.ok(html.includes('«La gobernadora respondió «hay que ser feliz»»'));
  assert.ok(html.includes('«Ya venía entre comillas»'));
  assert.ok(!html.includes('««'));
  assert.ok(html.includes('Comentario en Facebook · 19 nov'));
  assert.ok(html.includes('Es la primera vez en dos semanas que el indicador cruza el umbral.'));
  // Foto de la nota con su pie y el titular como texto alternativo.
  assert.ok(html.includes('alt="Miles marcharon en Hato Rey contra el gobierno"'));
  assert.ok(html.includes('Foto: ejemplo.com · 19 nov'));
});

test('gráfica de los últimos días: en rojo los días en o sobre el umbral', () => {
  const html = renderCrisisAlertHtml(FULL);
  assert.ok(html.includes('aria-label="Indicador de crisis de los últimos 3 días (umbral 40%): 17 nov: 22%; 18 nov: 52%; 19 nov: 61%"'));
  assert.ok(html.includes('En rojo, los días en o sobre el umbral de 40%.'));
  // 22 % en gris y sin cifra; 52 % y 61 % en rojo y con su cifra.
  const chart = html.slice(html.indexOf('role="img" aria-label="Indicador de crisis de los últimos'));
  const bars = Array.from(chart.slice(0, chart.indexOf('</table>\n              <div')).matchAll(/<td height="(\d+)" bgcolor="(#[0-9A-F]{6})"/g)).map((m) => m[2]);
  assert.deepEqual(bars.slice(0, 3), ['#A9ADB3', '#B42318', '#B42318']);
  assert.ok(chart.includes('>52%</div>'));
  assert.ok(chart.includes('>61%</div>'));
  assert.ok(!chart.includes('>22%</div>'));
  // Con menos de 2 puntos no hay gráfica.
  assert.ok(!renderCrisisAlertHtml({ ...FULL, scoreTrend: [{ label: '19 nov', score: 61 }] }).includes('ÚLTIMOS'));
});

test('quién lo está diciendo: medio, red, fecha, interacciones, enlace y miniatura opcional', () => {
  const html = renderCrisisAlertHtml(FULL);
  assert.ok(html.includes('<strong style="color:#121212;">Puerto Rico La Isla</strong> · Facebook · 19 nov, 11:05 a.m.'));
  assert.ok(html.includes('<strong style="color:#121212;">1,726</strong> interacciones'));
  assert.match(html, /<a href="https:\/\/example\.com\/p\/1"[^>]*>Ver la mención<\/a>/);
  assert.match(html, /<img src="https:\/\/example\.com\/t\.jpg" alt="" width="72" height="72"/);
  // Sin red, sin interacciones y sin enlace: la fila sale con lo que hay.
  assert.ok(html.includes('<strong style="color:#121212;">El Vocero</strong> · 19 nov, 1:15 p.m.'));
  assert.ok(html.includes('Jubilados piden respuestas.'));
});

test('atención prioritaria: campo opcional; si llega va entre filetes y la cabeza siguiente pierde el suyo', () => {
  const head = (html: string, label: string) => {
    const i = html.indexOf(label);
    return html.slice(html.lastIndexOf('<td', i), i);
  };
  const sin = renderCrisisAlertHtml(FULL);
  assert.ok(!sin.includes('ATENCIÓN PRIORITARIA'));
  assert.ok(head(sin, 'VOCES REPRESENTATIVAS').includes('border-top:1px solid'));
  for (const empty of [null, '', '  ', '<em></em>']) assert.ok(!renderCrisisAlertHtml({ ...FULL, attention: empty }).includes('ATENCIÓN PRIORITARIA'));

  const con = renderCrisisAlertHtml({ ...FULL, attention: 'Tener a mano la posición sobre los <strong>tres reclamos</strong>.' });
  assert.ok(con.includes('ATENCIÓN PRIORITARIA SUGERIDA'));
  assert.ok(con.includes('Tener a mano la posición sobre los <strong>tres reclamos</strong>.'));
  assert.ok(!head(con, 'VOCES REPRESENTATIVAS').includes('border-top'));
});

test('sin editorial (motivos, cuerpo, voces, menciones, contexto): no quedan rótulos vacíos', () => {
  const html = renderCrisisAlertHtml({ ...BASE, editorial: { ...BASE.editorial, lede: '' } });
  for (const absent of ['QUÉ LO ESTÁ EMPUJANDO', 'VOCES REPRESENTATIVAS', 'QUIÉN LO ESTÁ DICIENDO', 'EL CONTEXTO', 'ÚLTIMOS', 'class="deck"', '<img']) {
    assert.ok(!html.includes(absent), `no debe traer «${absent}»`);
  }
  assert.equal(h1(html), 'Titular de prueba');
  assert.ok(html.includes('>Indicador de crisis</div>'));
});

test('lo que escribe el modelo se sanea: en el cuerpo solo pasa el énfasis', () => {
  const html = renderCrisisAlertHtml({
    ...FULL,
    agencyName: 'Agencia <b>X</b>',
    editorial: {
      ...FULL.editorial,
      headline: 'Titular <script>x</script>',
      lede: 'Lede <i>y</i> & más',
      bodyParagraphsHtml: ['Texto con <strong>negrita</strong> y <script>alert(1)</script>.'],
      drivers: [{ label: 'Motivo <u>1</u>', description: 'Descripción <b>2</b>' }],
      closing: 'Cierre <z>',
    },
  });
  assert.equal(h1(html), 'Titular &lt;script&gt;x&lt;/script&gt;');
  assert.equal(deck(html), 'Lede &lt;i&gt;y&lt;/i&gt; &amp; más');
  assert.ok(html.includes('Texto con <strong>negrita</strong> y &lt;script&gt;alert(1)&lt;/script&gt;.'));
  assert.ok(html.includes('Motivo &lt;u&gt;1&lt;/u&gt;'));
  assert.ok(html.includes('Descripción &lt;b&gt;2&lt;/b&gt;'));
  assert.ok(html.includes('Cierre &lt;z&gt;'));
  assert.ok(html.includes('AGENCIA &lt;B&gt;X&lt;/B&gt;'));
  assert.ok(!html.includes('<script>'));
});

test('el reaviso dice desde cuándo está abierto y qué cambió', () => {
  const html = renderCrisisAlertHtml({ ...BASE, episode: EPISODE });
  assert.ok(html.includes('>DETECCIÓN DE CRISIS · REAVISO N.º 3 · 19 NOV</div>'));
  assert.ok(html.includes('EPISODIO ABIERTO · AVISO N.º 3'));
  assert.ok(html.includes('17 nov, 1:42 p.m.'));
  assert.ok(html.includes('(3 días)'));
  // En un reaviso el indicador no «cruzó»: sigue arriba.
  assert.ok(html.includes('sigue sobre el umbral, que es 40%'));
  // 52 % → 61 %: el cambio se calcula sobre lo que se muestra, y que suba va en rojo.
  assert.match(html, /color:#9B1C12;white-space:nowrap;">↑ 9 puntos</);
  // El volumen cambia sin que eso sea bueno o malo: gris.
  assert.match(html, /color:#5F6368;white-space:nowrap;">27 más</);
  assert.match(html, /color:#5F6368;white-space:nowrap;">11 más</);
  assert.ok(html.includes('Esta es la lectura más alta del episodio.'));
  assert.ok(html.includes('Cada lectura es la del día de su aviso: 18 nov y 19 nov (día en curso).'));
  assert.ok(!html.includes('p.m..'));
  // El bloque va tras las cifras y antes de los motivos.
  const full = renderCrisisAlertHtml({ ...FULL, episode: EPISODE });
  assert.ok(full.indexOf('EPISODIO ABIERTO') > full.indexOf('>Indicador de crisis</div>'));
  assert.ok(full.indexOf('EPISODIO ABIERTO') < full.indexOf('QUÉ LO ESTÁ EMPUJANDO'));
});

test('si la lectura más alta fue otro día, el reaviso lo dice; una baja de un punto va en singular y en verde', () => {
  const html = renderCrisisAlertHtml({ ...BASE, episode: { ...EPISODE, peak: { score: 0.71, dayLabel: '18 nov' } } });
  assert.ok(html.includes('La lectura más alta del episodio fue 71% (18 nov).'));
  const baja = renderCrisisAlertHtml({
    ...BASE,
    episode: { ...EPISODE, previous: { dayLabel: '19 nov', score: 0.614, totalMentions: 158, negativeCount: 80 }, current: { dayLabel: '19 nov', score: 0.604, totalMentions: 158, negativeCount: 71 } },
  });
  assert.match(baja, /color:#17693F;white-space:nowrap;">↓ 1 punto</);
  assert.ok(baja.includes('sin cambio'));
  assert.match(baja, /color:#5F6368;white-space:nowrap;">9 menos</);
  assert.ok(baja.includes('Las dos lecturas son del 19 nov, cada una a la hora de su aviso.'));
});

const CLOSE: CrisisCloseRenderData = {
  agencyName: 'Agencia de Prueba',
  agencyShortName: 'AP',
  closedAtLabel: '21 nov · 8:05 a.m. AST',
  openedAtLabel: '17 nov, 1:42 p.m.',
  daysOpen: 4,
  alertsSent: 4,
  closedDay: { dayLabel: '20 nov', score: 0.28, severity: 0.41, totalMentions: 74, negativeCount: 17 },
  peak: { score: 0.64, dayLabel: '19 nov' },
  threshold: 0.4,
  severityMin: 0.5,
  firstHeadline: 'Titular <del> primer aviso',
  dashboardUrl: 'https://citizenecho.com/overview?agency=ap&ver=crisis',
};

test('el cierre explica por qué se cerró, cuánto duró y cuántos avisos tuvo', () => {
  const html = renderCrisisCloseHtml(CLOSE);
  // Ya no es de alarma: la franja va en tinta, no en rojo.
  assert.deepEqual(strip(html), { rule: '#121212', cells: ['EPISODIO CERRADO', 'AGENCIA DE PRUEBA', '21 NOV · 8:05 A.M. AST'] });
  assert.ok(html.includes('>DETECCIÓN DE CRISIS · CIERRE DEL EPISODIO</div>'));
  assert.equal(h1(html), 'El episodio de crisis se cerró');
  assert.equal(deck(html), 'El 20 nov cerró con el riesgo de crisis en 28%, bajo el umbral de 40%. Estuvo abierto 4 días y tuvo 4 avisos.');
  // Cierre, lectura más alta (en rojo: sí estuvo sobre el umbral) y duración.
  assert.ok(html.includes('>Cierre del 20 nov</div>'));
  assert.match(html, /class="fig-v"[^>]*color:#121212;[^>]*>28%</);
  assert.ok(html.includes('umbral 40%'));
  assert.match(html, /class="fig-v"[^>]*color:#B42318;[^>]*>64%</);
  assert.match(html, /class="fig-v"[^>]*>4 días</);
  assert.ok(html.includes('4 avisos'));
  assert.ok(html.includes('20 nov: <strong style="color:#121212;">74</strong> menciones, <strong style="color:#121212;">17</strong> negativas (23%)'));
  // El titular guardado se escapa.
  assert.ok(html.includes('Se abrió el 17 nov, 1:42 p.m. con este aviso: «Titular &lt;del&gt; primer aviso».'));
  assert.ok(html.includes('Este es el último correo del episodio.'));
  assert.ok(html.includes('ABRIR LA VISTA DE CRISIS'));
  assert.ok(html.includes('<title>Radar by Citizen Echo · Episodio cerrado · AP · 20 nov</title>'));
});

test('cierre de un día sin lectura, sin titular guardado y con un solo aviso', () => {
  const html = renderCrisisCloseHtml({ ...CLOSE, alertsSent: 1, daysOpen: 1, firstHeadline: null, closedDay: { ...CLOSE.closedDay, score: null, severity: null, totalMentions: 1, negativeCount: 0 } });
  assert.equal(deck(html), 'El 20 nov no hubo conversación suficiente para calcular el índice (1 mención). Estuvo abierto 1 día y tuvo 1 aviso.');
  assert.match(html, /class="fig-v"[^>]*>—</);
  assert.ok(html.includes('<strong style="color:#121212;">1</strong> mención, <strong style="color:#121212;">0</strong> negativas'));
  assert.ok(!html.includes('EL EPISODIO.'));
  assert.ok(html.includes('QUÉ SIGUE.'));
});

test('motivo del cierre: severidad bajo el mínimo y día sin lectura', () => {
  assert.equal(
    crisisCloseReason({ ...CLOSE, closedDay: { ...CLOSE.closedDay, score: 0.45, severity: 0.3 } }),
    'El 20 nov cerró con el riesgo de crisis en 45%, pero con la severidad en 30%, bajo el mínimo de 50% que exige la regla.',
  );
  assert.equal(
    crisisCloseReason({ ...CLOSE, closedDay: { ...CLOSE.closedDay, score: null, totalMentions: 6 } }),
    'El 20 nov no hubo conversación suficiente para calcular el índice (6 menciones).',
  );
});

const INPUTS: CrisisEditorialInputs = {
  agencyName: 'Agencia de Prueba', agencyShortName: 'AP', generatedAtLabel: '19 nov · 2:05 p.m. AST',
  triggerDay: '2026-11-19', band: 'ALERTA',
  crisisRiskScore: 0.606, crisisRiskScore24hAgo: 0.524, crisisSeverity: 0.7,
  volumeVsAvg7Pct: 40, volumeAnomalyZscore: 1.2,
  totalMentions: 158, negativeCount: 71, negativeShare: 71 / 158, prevDayTotal: 131, prevDayNegative: 60,
  topNegativeTopics: [], topNegativeMunicipalities: [], sampleMentions: [],
};

test('el prompt del primer aviso no cambia; el del reaviso lleva el contexto', () => {
  const first = buildCrisisEditorialPrompt(INPUTS);
  assert.ok(!first.includes('REAVISO'));
  assert.ok(first.includes('BANDA ACTUAL: ALERTA\n\nINDICADORES DE CRISIS'));
  const again = buildCrisisEditorialPrompt({
    ...INPUTS,
    episode: { alertNumber: 2, openedDay: '2026-11-18', daysOpen: 2, previousDay: '2026-11-18', previousScore: 0.524 },
  });
  assert.ok(again.includes('ESTE CORREO ES UN REAVISO (aviso n.º 2)'));
  assert.ok(again.includes('Crisis Score 52%. Ahora: 61% (subió 9 puntos)'));
});

test('aviso por un día ya cerrado: lo dice en el antetítulo y antes que cualquier cifra', () => {
  const html = renderCrisisAlertHtml({ ...BASE, triggerDayClosed: true });
  assert.ok(html.includes('>DETECCIÓN DE CRISIS · 19 NOV (DÍA CERRADO)</div>'));
  assert.ok(html.includes('<strong>Este aviso es por el 19 nov, un día ya cerrado.</strong>'));
  assert.ok(html.includes('Las cifras son las del día completo.'));
  assert.ok(html.indexOf('un día ya cerrado') < html.indexOf('>Indicador de crisis</div>'));
  assert.ok(!renderCrisisAlertHtml(BASE).includes('un día ya cerrado'));
  assert.ok(!renderCrisisAlertHtml(BASE).includes('DÍA CERRADO'));
});

test('robustez de correo: sin flex ni grid ni position, sin text-transform, y celdas de color con bgcolor', () => {
  for (const html of [renderCrisisAlertHtml({ ...FULL, episode: EPISODE, attention: 'Atención.' }), renderCrisisCloseHtml({ ...CLOSE, scoreTrend: FULL.scoreTrend })]) {
    const body = html.slice(html.indexOf('<body'));
    for (const banned of ['display:flex', 'display:grid', 'position:absolute', 'position:relative', 'text-transform']) {
      assert.ok(!body.includes(banned), `no debe usar ${banned}`);
    }
    for (const td of body.match(/<td[^>]*background-color:#[0-9A-Fa-f]{6}[^>]*>/g) ?? []) assert.match(td, /bgcolor="#[0-9A-Fa-f]{6}"/);
    for (const img of body.match(/<img[^>]*>/g) ?? []) {
      assert.match(img, / width="\d+"/);
      assert.match(img, / alt="[^"]*"/);
    }
    assert.ok(!/\bECO\b/.test(body));
  }
});

test('el prompt de un día cerrado no habla del día en curso', () => {
  const p = buildCrisisEditorialPrompt({ ...INPUTS, triggerDayClosed: true });
  assert.ok(p.includes('un día ya CERRADO (completo), NO el día en curso'));
  assert.ok(!p.includes('el día EN CURSO (parcial)'));
  assert.ok(buildCrisisEditorialPrompt(INPUTS).includes('el día EN CURSO (parcial)'));
});
