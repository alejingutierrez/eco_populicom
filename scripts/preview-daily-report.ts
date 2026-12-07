/**
 * Preview local del template del REPORTE DIARIO, en el cromo «Primera plana»
 * (dic 2026).
 *
 * Datos de ejemplo: el Diario del lunes 7 dic 2026 de la Gobernadora (semana
 * del 30 nov al 6 dic, `scripts/lib/preview-sample.ts`), con todos los textos
 * del motor: bajada, contexto, viñetas con titular, atención prioritaria,
 * nombre y punto abierto de cada asunto, lo que se dijo y días pico. La prosa
 * no lleva conteos de menciones: las cifras van en «La semana en cifras».
 *
 * Uso: tsx scripts/preview-daily-report.ts
 *      → apps/web/public/emails/daily-report-preview.html           (con foto)
 *      → apps/web/public/emails/daily-report-preview-sin-foto.html  (sin foto, tres viñetas)
 *      → apps/web/public/emails/daily-report-preview-legacy.html    (sin motor)
 *
 * La variante `-legacy` es el correo cuando NO llega el texto del motor
 * (`composer_mode = legacy`, o el motor falló): sin bajada, contexto,
 * atención ni asuntos; las viñetas vienen sin titular y los deltas, sin base
 * mínima.
 */

import { buildDailyMethodologyNote, renderDailyReportHtml, type DailyReportRenderData } from '../packages/shared/src/email/render-daily-report.ts';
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
  SAMPLE_PREV_TOTALS,
  SAMPLE_TOTALS,
  mockImage,
} from './lib/preview-sample.ts';

const totals = SAMPLE_TOTALS;
const prev = SAMPLE_PREV_TOTALS;

// Foto de la nota del día: en producción es la foto de una noticia. Aquí un
// marcador, para ver el espacio con foto y sin foto.
const MOCK_HERO = mockImage(1136, 600, 'Foto de la nota del día');

// Con el motor (agentic): base mínima de 30 para el % (positivas 28 → 13 va
// como diferencia en menciones).
const minBase = (cur: number, p: number) =>
  p >= 30 ? formatDelta(cur, p, { kind: 'percent', decimals: 0 }) : formatDelta(cur, p, { kind: 'absolute', decimals: 0 });

const data: DailyReportRenderData = {
  agencyName: SAMPLE_AGENCY.agencyName,
  agencyShortName: SAMPLE_AGENCY.agencyShortName,
  agencyKicker: SAMPLE_AGENCY.agencyKicker,
  periodLabel: SAMPLE_PERIOD,
  updatedAtLabel: '7 dic, 6:00 a.m. AST',
  issueDateLabel: 'lunes 7 dic 2026',
  totals,
  deltaVsPrev: { negative: -50, neutral: 82, positive: -54 },
  deltaDisplay: {
    negative: minBase(totals.negative, prev.negative),
    neutral: minBase(totals.neutral, prev.neutral),
    positive: minBase(totals.positive, prev.positive),
  },
  dailySeries: SAMPLE_DAILY_SERIES,
  topicsTable: [
    { topic: 'Política Partidista y Estatus', subtopics: '', total: 179, secondaryCount: 0, negative: 28, neutral: 149, positive: 2 },
    { topic: 'Gestión Institucional y Faceta Personal', subtopics: '', total: 134, secondaryCount: 0, negative: 0, neutral: 130, positive: 4 },
    { topic: 'Energía y Agua', subtopics: '', total: 107, secondaryCount: 0, negative: 11, neutral: 93, positive: 3 },
    { topic: 'Legislación y Acción Ejecutiva', subtopics: '', total: 104, secondaryCount: 0, negative: 2, neutral: 100, positive: 2 },
    { topic: 'Economía y Asuntos Fiscales', subtopics: '', total: 64, secondaryCount: 0, negative: 5, neutral: 58, positive: 1 },
    { topic: 'Otros tópicos (4)', subtopics: '', total: 54, secondaryCount: 0, negative: 19, neutral: 34, positive: 1, isOther: true },
  ],
  insights: SAMPLE_INSIGHTS,
  dailySummary: {
    label: 'Resumen del día · 6 dic',
    headline: 'González Colón cierra la convención del PNP en Cabo Rojo y reafirma candidatura a 2028',
    paragraph:
      'El PNP terminó el domingo en Cabo Rojo su primera convención en el oeste. La gobernadora reafirmó que buscará la reelección y el partido fijó como meta recuperar siete alcaldías de la región, según El Nuevo Día y Noticias de Ponce.',
    // «También ayer»: los demás hechos del día, cada uno con su titular.
    highlights: [
      '<strong>La gobernadora firma trece medidas en tres días</strong> Los cambios tocan licencias de conducir, pagos en efectivo, entrega voluntaria de armas, procedimientos judiciales y plásticos de un solo uso, informó El Vocero.',
      '<strong>Evalúa retirar fondos de repavimentación a municipios</strong> La gobernadora dijo que contempla quitárselos a los que no los han usado para repavimentar carreteras, reportó Editorial Semana.',
    ],
  },
  // Indicadores compuestos NUMÉRICOS: los mismos valores crudos que produce
  // calculateMetrics, formateados por la capa única, con su delta de 7 días.
  metrics: {
    crisis: { display: formatMetric('crisis', 0.04), delta: formatDelta(4, 16, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true }) },
    bhi: { display: formatMetric('bhi', 0.5) },
    nss: { display: formatMetric('nss', -8.1), delta: formatDelta(-8.1, -21.8, { kind: 'absolute', decimals: 1 }) },
  },
  overviewUrl: `https://citizenecho.com/overview?agency=${SAMPLE_AGENCY.slug}`,
  heroImage: { url: MOCK_HERO, caption: 'Foto: foronoticioso.com · 6 dic' },
  interpretation: {
    insightsWindowLabel: 'últimos 7 días',
    composition: { weekPct: 0, prevWeekPct: 1 },
    methodologyNote: buildDailyMethodologyNote({ periodLabel: SAMPLE_PERIOD, dayLabel: 'domingo 6 de diciembre', minDeltaBase: 30 }),
    sustainedLevel: SAMPLE_LEVEL,
    openIssues: SAMPLE_OPEN_ISSUES,
    editorial: {
      deck: 'A las críticas por el evento respondió «hay que ser feliz». El mismo día dijo que evalúa retirar los fondos de repavimentación a los municipios que no los han usado.',
      context: 'La convención llegó con ausencias: el martes, varios alcaldes del PNP, entre ellos el presidente de la Federación de Alcaldes, confirmaron que no asistirían. A quienes cuestionaron la celebración del evento, la gobernadora les respondió el domingo «hay que ser feliz», reportó CyberNews.',
      attention: SAMPLE_ATTENTION,
      issueTitles: SAMPLE_ISSUE_TITLES,
      peaks: SAMPLE_PEAKS,
    },
  },
};

// Sin foto y con tres viñetas: la impar del final ocupa el ancho completo.
const sinFoto: DailyReportRenderData = {
  ...data,
  heroImage: null,
  dailySummary: {
    ...data.dailySummary,
    highlights: [
      ...(data.dailySummary.highlights ?? []),
      '<strong>Mujeres Progresistas ratifica su directiva</strong> La alcaldesa de Vega Alta asumió la presidencia en el Centro de Convenciones de Cabo Rojo, informó El Nuevo Día.',
    ],
  },
};

// Sin el motor: el correo legacy entero. Los deltas van siempre en %, las
// viñetas no traen titular y no hay interpretación.
const { interpretation: _omit, issueDateLabel: _omitDate, ...base } = data;
const legacy: DailyReportRenderData = {
  ...base,
  deltaDisplay: {
    negative: formatDelta(totals.negative, prev.negative, { kind: 'percent', decimals: 0 }),
    neutral: formatDelta(totals.neutral, prev.neutral, { kind: 'percent', decimals: 0 }),
    positive: formatDelta(totals.positive, prev.positive, { kind: 'percent', decimals: 0 }),
  },
  dailySummary: {
    label: 'Resumen del día · 6 dic',
    headline: 'La convención del PNP en Cabo Rojo cierra una semana de tono informativo',
    paragraph:
      'El domingo la conversación giró en torno al cierre de la convención del <strong>PNP</strong> en Cabo Rojo, donde la gobernadora reafirmó que buscará la reelección. La cobertura fue mayormente informativa, con El Nuevo Día y Noticias de Ponce entre los medios que la reseñaron.',
    highlights: [
      'La firma de medidas de la semana se mantuvo en la conversación con cobertura neutral de El Vocero.',
      'El comentario sobre los fondos de repavimentación de los municipios lo recogió Editorial Semana.',
    ],
  },
};

const repoRoot = join(__dirname, '..');
const variants: Array<{ file: string; data: DailyReportRenderData }> = [
  { file: 'daily-report-preview.html', data },
  { file: 'daily-report-preview-sin-foto.html', data: sinFoto },
  { file: 'daily-report-preview-legacy.html', data: legacy },
];
for (const v of variants) {
  const html = renderDailyReportHtml(v.data);
  const outPath = join(repoRoot, 'apps', 'web', 'public', 'emails', v.file);
  writeFileSync(outPath, html, 'utf8');
  console.log(`Preview escrito: ${outPath} (${html.length} bytes)`);
}
