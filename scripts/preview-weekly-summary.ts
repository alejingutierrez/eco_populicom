/**
 * Preview local del template del RESUMEN SEMANAL comparativo (viernes), en el
 * cromo «Primera plana» (dic 2026).
 *
 * Datos de ejemplo: la semana del 30 nov al 6 dic 2026 de la Gobernadora
 * (`scripts/lib/preview-sample.ts`), con todos los textos del motor: bajada,
 * contexto, viñetas con titular, atención prioritaria, nombre y punto abierto
 * de cada asunto, comparación, lo que se dijo y días pico. La prosa no lleva
 * conteos de menciones: las cifras van en «La semana en cifras».
 *
 * Uso: tsx scripts/preview-weekly-summary.ts
 *      → apps/web/public/emails/weekly-summary-preview.html           (con foto)
 *      → apps/web/public/emails/weekly-summary-preview-sin-foto.html  (sin foto ni miniaturas)
 *      → apps/web/public/emails/weekly-summary-preview-legacy.html    (sin motor)
 *
 * La variante `-legacy` es el correo cuando NO llega el texto del motor
 * (`composer_mode = legacy`, o el motor falló): sin bajada, contexto,
 * atención, asuntos ni «lo que se dijo»; las viñetas vienen sin titular y los
 * deltas, sin base mínima.
 */

import { buildWeeklyMethodologyNote, renderWeeklySummaryHtml, type WeeklySummaryRenderData } from '../packages/shared/src/email/render-weekly-summary.ts';
import { formatMetric, formatDelta } from '../packages/shared/src/format/metrics-display.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SAMPLE_AGENCY,
  SAMPLE_ATTENTION,
  SAMPLE_DAILY_SERIES,
  SAMPLE_INSIGHTS,
  SAMPLE_ISSUE_TITLES,
  SAMPLE_LEVEL,
  SAMPLE_OPEN_ISSUES,
  SAMPLE_PEAKS,
  SAMPLE_PERIOD,
  SAMPLE_PREV_DAILY_TOTALS,
  SAMPLE_PREV_PERIOD,
  SAMPLE_PREV_TOTALS,
  SAMPLE_TOTALS,
  mockImage,
} from './lib/preview-sample.ts';

const totals = SAMPLE_TOTALS;
const prevTotals = SAMPLE_PREV_TOTALS;

// En producción: la foto de la nota más resonante y la imagen de cada post.
const MOCK_HERO = mockImage(1136, 600, 'Foto de la nota más resonante');
const MOCK_THUMB = mockImage(144, 144, 'foto');

// Con el motor (agentic): base mínima de 30 para el % (una base previa menor
// va como diferencia en menciones).
const minBase = (cur: number, prev: number, invert = false) =>
  prev === 0 || prev >= 30
    ? formatDelta(cur, prev, { kind: 'percent', decimals: 0, invert })
    : formatDelta(cur, prev, { kind: 'absolute', decimals: 0, invert });

const topics: Array<{ topic: string; cur: number; prev: number; negShare: number | null }> = [
  { topic: 'Política Partidista y Estatus', cur: 179, prev: 142, negShare: 16 },
  { topic: 'Gestión Institucional y Faceta Personal', cur: 134, prev: 61, negShare: 0 },
  { topic: 'Energía y Agua', cur: 107, prev: 88, negShare: 10 },
  { topic: 'Legislación y Acción Ejecutiva', cur: 104, prev: 47, negShare: 2 },
  { topic: 'Economía y Asuntos Fiscales', cur: 64, prev: 52, negShare: 8 },
  { topic: 'Seguridad y Justicia', cur: 21, prev: 17, negShare: 38 },
  { topic: 'Educación', cur: 18, prev: 0, negShare: 56 },
  { topic: 'Gabinete y Nombramientos', cur: 1, prev: 40, negShare: 0 },
];

const data: WeeklySummaryRenderData = {
  agencyName: SAMPLE_AGENCY.agencyName,
  agencyShortName: SAMPLE_AGENCY.agencyShortName,
  agencyKicker: SAMPLE_AGENCY.agencyKicker,
  weekLabel: SAMPLE_PERIOD,
  prevWeekLabel: SAMPLE_PREV_PERIOD,
  updatedAtLabel: '7 dic, 6:00 a.m. AST',
  totals,
  prevTotals,
  totalDelta: minBase(totals.total, prevTotals.total),
  sentimentDelta: {
    negative: minBase(totals.negative, prevTotals.negative, true),
    neutral: minBase(totals.neutral, prevTotals.neutral),
    positive: minBase(totals.positive, prevTotals.positive),
  },
  // Indicadores compuestos NUMÉRICOS: los mismos valores crudos que produce
  // calculateMetrics, formateados por la capa única, con su delta semanal.
  metrics: {
    crisis: {
      display: formatMetric('crisis', 0.04),
      delta: formatDelta(4, 16, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true }),
    },
    bhi: {
      display: formatMetric('bhi', 0.5),
      delta: formatDelta(5.5, 5.1, { kind: 'absolute', decimals: 1, suffix: '' }),
    },
    nss: {
      display: formatMetric('nss', -8.1),
      delta: formatDelta(-8.1, -21.8, { kind: 'absolute', decimals: 1 }),
    },
    polarization: {
      display: formatMetric('polarization', 4),
      delta: formatDelta(4, 12, { kind: 'absolute', decimals: 0, suffix: ' pts' }),
    },
  },
  // Cada día junto al mismo día de la semana anterior.
  dailyCompare: SAMPLE_DAILY_SERIES.map((d, i) => ({
    label: d.dayLabel,
    cur: d.negative + d.neutral + d.positive,
    prev: SAMPLE_PREV_DAILY_TOTALS[i],
  })),
  heroImage: { url: MOCK_HERO, caption: 'Foto: El Vocero · 3 dic' },
  weeklyHeadline: 'González Colón nombra el comité de transición de LUMA; Rosselló asiste a la convención del PNP',
  weeklySummary:
    'El jueves, después de que el Tribunal Supremo declarara nula la extensión del contrato de LUMA Energy, la gobernadora anunció el comité que la asesorará en el relevo; el primer nombre es el del ingeniero Carlos Pesquera. El viernes, Ricardo Rosselló asistió a la convención del PNP y se sentó en la mesa principal, a unos asientos de ella.',
  // «Qué cambió»: la comparación contra la semana anterior, cada ítem con su titular.
  highlights: [
    '<strong>De la marcha a la agenda de gobierno</strong> La semana anterior tuvo la marcha del Día de Indignación Nacional, el viernes 27. Esta trató sobre la salida de LUMA, la convención del PNP y el recibimiento a Miss Universe.',
    '<strong>Las críticas vinieron del propio PNP y de exfuncionarios</strong> Rivera Schatz, por su propuesta de enmienda constitucional; los alcaldes que no fueron a la convención; y la exsecretaria de DACO Valerie Rodríguez Erazo, por el costo de anular el contrato de LUMA, según NotiCel, El Vocero y Radio Isla.',
    '<strong>Gabinete y nombramientos casi no apareció</strong> Fue uno de los tópicos de la semana anterior y esta prácticamente salió de la conversación.',
  ],
  topicsCompare: topics.map((t) => ({ ...t, delta: minBase(t.cur, t.prev) })),
  goneTopics: [
    { topic: 'Salud', prev: 7 },
    { topic: 'Turismo y Cultura', prev: 5 },
  ],
  topMentions: [
    {
      sourceLabel: 'Jugando Pelota Dura',
      title: null,
      snippet: 'La gobernadora anuncia el comité que la asesorará en la transición para relevar a LUMA Energy; el primer nombre es el del ingeniero Carlos Pesquera.',
      url: 'https://www.facebook.com/ejemplo/posts/1',
      engagementLabel: '2,140 interacciones',
      publishedAtLabel: '3 dic',
      tone: 'neutral',
      imageUrl: MOCK_THUMB,
    },
    {
      sourceLabel: 'Noticentro (WAPA)',
      title: null,
      snippet: 'Recibimiento oficial a Jennifer Barreto, Miss Universe 2026.',
      url: 'https://www.instagram.com/p/ejemplo2',
      engagementLabel: '1,870 interacciones',
      publishedAtLabel: '2 dic',
      tone: 'neutral',
      imageUrl: MOCK_THUMB,
    },
    {
      sourceLabel: 'Jay Fonseca',
      title: null,
      snippet: 'Ricardo Rosselló asiste a la convención del PNP y se sienta en la mesa principal, a unos asientos de la gobernadora.',
      url: 'https://www.facebook.com/ejemplo/posts/3',
      engagementLabel: '1,262 interacciones',
      publishedAtLabel: '4 dic',
      tone: 'neutral',
    },
    {
      sourceLabel: 'NotiCel',
      title: 'Rivera Schatz: no vale la pena consultar con la gobernadora la enmienda constitucional',
      snippet: 'El senador dijo que no vale la pena consultar con la gobernadora su propuesta de enmienda constitucional.',
      url: 'https://www.noticel.com/ejemplo',
      engagementLabel: '640 interacciones',
      publishedAtLabel: '1 dic',
      tone: 'negative',
      imageUrl: MOCK_THUMB,
    },
    {
      sourceLabel: 'Molusco',
      title: null,
      snippet: 'Molusco celebra la firma de la Ley 239-2026, que fija por edad la elegibilidad atlética escolar.',
      url: 'https://www.instagram.com/p/ejemplo5',
      engagementLabel: '410 interacciones',
      publishedAtLabel: '4 dic',
      tone: 'positive',
    },
  ],
  dashboardUrl: `https://citizenecho.com/overview?agency=${SAMPLE_AGENCY.slug}`,
  interpretation: {
    windowLabel: SAMPLE_PERIOD,
    prevWindowLabel: SAMPLE_PREV_PERIOD,
    // «También esta semana»: los demás hechos, cada uno con su titular.
    weekHighlights: [
      '<strong>La gobernadora firma trece medidas en tres días</strong> Los cambios tocan licencias de conducir, pagos en efectivo, entrega voluntaria de armas, procedimientos judiciales y plásticos de un solo uso, informó El Vocero.',
      '<strong>El gobierno recibe a Jennifer Barreto, Miss Universe 2026</strong> El recibimiento oficial fue uno de los asuntos con más conversación de la semana, con Noticentro (WAPA) como voz principal.',
      '<strong>Evalúa retirar fondos de repavimentación a municipios</strong> La gobernadora dijo que contempla quitárselos a los que no los han usado para repavimentar carreteras, reportó Editorial Semana.',
      '<strong>Mujeres Progresistas ratifica su directiva</strong> La alcaldesa de Vega Alta asumió la presidencia en el Centro de Convenciones de Cabo Rojo, informó El Nuevo Día.',
    ],
    insights: SAMPLE_INSIGHTS,
    composition: { weekPct: 0, prevWeekPct: 1 },
    methodologyNote: buildWeeklyMethodologyNote({ weekLabel: SAMPLE_PERIOD, prevWeekLabel: SAMPLE_PREV_PERIOD, minDeltaBase: 30 }),
    sustainedLevel: SAMPLE_LEVEL,
    openIssues: SAMPLE_OPEN_ISSUES,
    editorial: {
      deck: 'El Tribunal Supremo anuló la extensión del contrato de LUMA y la gobernadora anunció quiénes dirigirán el relevo. En la convención anunció, junto a Rosselló, una estrategia por la estadidad.',
      context: 'La semana anterior había cerrado con la marcha del Día de Indignación Nacional, el viernes 27 en Hato Rey. La convención del PNP llegó con ausencias: desde el martes, varios alcaldes del partido, entre ellos el presidente de la Federación de Alcaldes, confirmaron que no asistirían.',
      attention: SAMPLE_ATTENTION,
      issueTitles: SAMPLE_ISSUE_TITLES,
      peaks: SAMPLE_PEAKS,
    },
  },
};

// Sin el motor: el correo legacy entero. Los deltas van siempre en %, las
// viñetas no traen titular (abren por el sujeto en <strong>, como las escribe
// el prompt legacy) y no hay interpretación.
const { interpretation: _omit, ...base } = data;
const legacy: WeeklySummaryRenderData = {
  ...base,
  totalDelta: formatDelta(totals.total, prevTotals.total, { kind: 'percent', decimals: 0 }),
  sentimentDelta: {
    negative: formatDelta(totals.negative, prevTotals.negative, { kind: 'percent', decimals: 0, invert: true }),
    neutral: formatDelta(totals.neutral, prevTotals.neutral, { kind: 'percent', decimals: 0 }),
    positive: formatDelta(totals.positive, prevTotals.positive, { kind: 'percent', decimals: 0 }),
  },
  topicsCompare: topics.map((t) => ({ ...t, delta: formatDelta(t.cur, t.prev, { kind: 'percent', decimals: 0 }) })),
  weeklyHeadline: 'La salida de LUMA y la convención del PNP ocupan la semana de la gobernadora',
  weeklySummary:
    'La conversación pasó de la marcha del viernes 27 a la agenda de gobierno: la gobernadora anunció el comité de transición para relevar a <strong>LUMA Energy</strong> y cerró la semana en la convención del <strong>PNP</strong>, a la que asistió Ricardo Rosselló. La negatividad retrocedió y el tono dominante fue informativo.',
  highlights: [
    '<strong>Energía y Agua</strong> creció tras el anuncio del comité de transición de LUMA, con cobertura mayormente informativa.',
    'La <strong>negatividad</strong> bajó frente a la semana de la marcha del Día de Indignación Nacional.',
    '<strong>Gabinete y Nombramientos</strong> prácticamente salió de la conversación.',
  ],
};

const repoRoot = join(__dirname, '..');
const variants: Array<{ file: string; data: WeeklySummaryRenderData }> = [
  { file: 'weekly-summary-preview.html', data },
  { file: 'weekly-summary-preview-sin-foto.html', data: { ...data, heroImage: null, topMentions: data.topMentions?.map((m) => ({ ...m, imageUrl: null })) } },
  { file: 'weekly-summary-preview-legacy.html', data: legacy },
];
for (const v of variants) {
  const html = renderWeeklySummaryHtml(v.data);
  const outPath = join(repoRoot, 'apps', 'web', 'public', 'emails', v.file);
  writeFileSync(outPath, html, 'utf8');
  console.log(`Preview escrito: ${outPath} (${html.length} bytes)`);
}
