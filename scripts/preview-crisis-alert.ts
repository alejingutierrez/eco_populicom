/**
 * Preview local del template de alerta de crisis («Primera plana», dic 2026).
 *
 * Datos de ejemplo: el episodio que abrió la marcha del Día de Indignación
 * Nacional (Gobernadora, viernes 27 nov 2026). Cubre los casos típicos:
 * - Banda ALERTA con el indicador recién sobre el umbral (41% contra 40%)
 * - Franja de cifras con velocidad, y la nota del día previo y de hace 24 h
 * - 14 días de indicador: solo el último cruza el umbral
 * - 3 motivos con titular, cuerpo de 3 párrafos, atención prioritaria
 *   (campo opcional: hoy ningún lambda lo produce), 3 voces y 4 menciones,
 *   unas con miniatura y otras sin ella
 * - Foto de la nota opcional
 *
 * Los textos son ilustrativos: la prosa no lleva conteos de menciones (las
 * cifras van en la franja y en la tabla).
 *
 * Escribe los CUATRO correos del episodio (COR-02, nov 2026):
 *   crisis-alert-preview.html        primer aviso
 *   crisis-reaviso-preview.html      reaviso (banda CRISIS), con «Episodio abierto»
 *   crisis-dia-cerrado-preview.html  aviso por un día que cruzó el umbral ya cerrado
 *   crisis-cierre-preview.html       cierre del episodio
 *
 * Uso: tsx scripts/preview-crisis-alert.ts
 *      → escribe en apps/web/public/emails/
 *      → abrir en http://localhost:3000/emails/crisis-alert-preview.html
 */

import {
  renderCrisisAlertHtml,
  renderCrisisCloseHtml,
  type CrisisAlertRenderData,
  type CrisisCloseRenderData,
} from '../packages/shared/src/email/render-crisis-alert.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SAMPLE_AGENCY, mockImage } from './lib/preview-sample.ts';

// En producción: la foto de una noticia del episodio y la imagen de cada post.
const MOCK_HERO = mockImage(1136, 600, 'Foto de una nota del episodio');
const MOCK_THUMB = mockImage(144, 144, 'foto');

// Indicador de crisis del 14 al 27 nov: solo el último día cruza el umbral.
const TREND_DAYS = ['14 nov', '15 nov', '16 nov', '17 nov', '18 nov', '19 nov', '20 nov', '21 nov', '22 nov', '23 nov', '24 nov', '25 nov', '26 nov', '27 nov'];
const TREND_SCORES = [12, 9, 14, 18, 11, 8, 15, 22, 19, 13, 16, 24, 29, 41];

const data: CrisisAlertRenderData = {
  agencyName: SAMPLE_AGENCY.agencyName,
  agencyShortName: SAMPLE_AGENCY.agencyShortName,
  detectedAtLabel: '27 nov · 2:10 p.m. AST',
  triggerDayLabel: '27 nov',
  band: 'ALERTA',

  metrics: {
    crisisRiskScore: 0.41,
    crisisRiskScore24hAgo: 0.29,
    crisisSeverity: 0.88,
    volumeVsAvg7Pct: 58,
  },

  volume: {
    totalMentions: 57,
    negativeCount: 30,
    negativeShare: 30 / 57,
    prevDayTotal: 52,
    prevDayNegative: 14,
  },

  topNegativeTopics: [
    { topic: 'Críticas y Controversias', total: 22, negative: 18, negativeShare: 18 / 22 },
    { topic: 'Economía y Asuntos Fiscales', total: 14, negative: 8, negativeShare: 8 / 14 },
    { topic: 'Gestión Institucional y Faceta Personal', total: 9, negative: 4, negativeShare: 4 / 9 },
  ],

  topNegativeMunicipalities: [
    { municipality: 'San Juan', total: 31, negative: 19 },
  ],

  highlightedMentions: [
    {
      sourceLabel: 'Puerto Rico La Isla',
      networkLabel: 'Facebook',
      snippet: 'Más de 4,000 manifestantes marchan en Hato Rey y bloquean el Expreso Las Américas en el Día de Indignación Nacional.',
      url: 'https://www.facebook.com/ejemplo/posts/1',
      publishedAtLabel: '27 nov, 11:05 a.m.',
      engagementLabel: '1,726 interacciones',
      imageUrl: MOCK_THUMB,
    },
    {
      sourceLabel: 'Jay Fonseca',
      networkLabel: 'Facebook',
      snippet: 'Miles marchan en las inmediaciones de Plaza Las Américas con reclamos de justicia salarial, retiro digno y servicios esenciales.',
      url: 'https://www.facebook.com/ejemplo/posts/2',
      publishedAtLabel: '27 nov, 12:40 p.m.',
      engagementLabel: '1,262 interacciones',
      imageUrl: null,
    },
    {
      sourceLabel: 'Noticentro (WAPA)',
      networkLabel: 'Instagram',
      snippet: 'Más de 30 organizaciones convocan a protestar contra «las acciones e inacciones» del gobierno.',
      url: 'https://www.instagram.com/p/ejemplo3',
      publishedAtLabel: '27 nov, 9:30 a.m.',
      engagementLabel: '798 interacciones',
      imageUrl: MOCK_THUMB,
    },
    {
      sourceLabel: 'El Vocero',
      networkLabel: 'Noticias',
      snippet: 'Trabajadores, jubilados y ambientalistas piden respuestas por el alto costo de vida, el deterioro de los servicios esenciales y las deudas con empleados públicos.',
      url: 'https://www.elvocero.com/ejemplo',
      publishedAtLabel: '27 nov, 1:15 p.m.',
      imageUrl: MOCK_THUMB,
    },
  ],

  scoreTrend: TREND_DAYS.map((label, i) => ({ label, score: TREND_SCORES[i] })),
  scoreThreshold: 40,

  heroImageUrl: MOCK_HERO,
  heroImageCaption: 'Foto: El Vocero · 27 nov',

  editorial: {
    headline: 'Miles marcharon en Hato Rey en el Día de Indignación Nacional contra el gobierno de González Colón',
    lede: 'Más de 30 organizaciones convocaron la marcha en las inmediaciones de Plaza Las Américas, con reclamos de justicia salarial, retiro digno y servicios esenciales dirigidos a la gobernadora.',
    bodyParagraphsHtml: [
      'El viernes 27, más de 30 organizaciones marcharon en Hato Rey, en las inmediaciones de Plaza Las Américas, en lo que llamaron el <strong>Día de Indignación Nacional</strong>. La convocatoria llamó a protestar contra «las acciones e inacciones» del gobierno, reportó Noticentro (WAPA).',
      'Los reclamos son de <strong>costo de vida y servicios</strong>: trabajadores, jubilados y ambientalistas pidieron respuestas por el alto costo de vida, el deterioro de los servicios esenciales y las deudas con empleados públicos, según El Vocero.',
      'La marcha <strong>bloqueó el Expreso Las Américas</strong> y Puerto Rico La Isla reportó más de 4,000 manifestantes. La conversación del día se concentró en publicaciones de medios y de figuras con mucho alcance en Facebook e Instagram.',
    ],
    representativeVoices: [
      {
        quote: 'Más de 30 organizaciones llaman a protestar contra las acciones e inacciones del gobierno.',
        attribution: 'Noticentro (WAPA) · 27 nov',
        tone: 'negative',
      },
      {
        quote: 'Trabajadores, jubilados y ambientalistas reclaman por el costo de vida, los servicios esenciales y las deudas con empleados públicos.',
        attribution: 'El Vocero · 27 nov',
        tone: 'negative',
      },
      {
        quote: 'La marcha bloquea el Expreso Las Américas; hay más de 4,000 manifestantes.',
        attribution: 'Puerto Rico La Isla · 27 nov',
        tone: 'neutral',
      },
    ],
    drivers: [
      {
        label: 'La convocatoria reunió a más de 30 organizaciones',
        description: 'Llamaron a protestar contra «las acciones e inacciones» del gobierno, reportó Noticentro (WAPA).',
      },
      {
        label: 'Los reclamos son de costo de vida y servicios',
        description: 'Trabajadores, jubilados y ambientalistas pidieron respuestas por el alto costo de vida, el deterioro de los servicios esenciales y las deudas con empleados públicos, según El Vocero.',
      },
      {
        label: 'La marcha bloqueó el Expreso Las Américas',
        description: 'Puerto Rico La Isla reportó más de 4,000 manifestantes.',
      },
    ],
    closing: 'Es la primera vez en dos semanas que el indicador cruza el umbral.',
  },

  // Campo opcional de «Primera plana»: hoy ningún lambda lo produce.
  attention: 'Tener a mano la posición sobre los tres reclamos de la marcha: justicia salarial, retiro digno y servicios esenciales.',

  dashboardUrl: `https://citizenecho.com/overview?agency=${SAMPLE_AGENCY.slug}&ver=crisis`,
};

// __dirname (no cwd): el preview debe aterrizar en el repo del script aunque
// se invoque con tsx desde el monorepo principal.
const outDir = join(__dirname, '..', 'apps/web/public/emails');

// Reaviso: mismo episodio, al día siguiente. El indicador subió a banda
// CRISIS y el titular cuenta qué cambió, no que «empieza» una crisis.
const followup: CrisisAlertRenderData = {
  ...data,
  detectedAtLabel: '28 nov · 2:15 p.m. AST',
  triggerDayLabel: '28 nov',
  band: 'CRISIS',
  metrics: { crisisRiskScore: 0.61, crisisRiskScore24hAgo: 0.41, crisisSeverity: 0.92, volumeVsAvg7Pct: 71 },
  volume: { totalMentions: 64, negativeCount: 38, negativeShare: 38 / 64, prevDayTotal: 118, prevDayNegative: 61 },
  editorial: {
    ...data.editorial,
    headline: 'Los reclamos de la marcha siguen en la conversación un día después',
    lede: 'El episodio abierto ayer no cede: medios y cuentas de mucho alcance siguen publicando sobre los reclamos de justicia salarial, retiro digno y servicios esenciales.',
    closing: 'El indicador lleva dos días seguidos sobre el umbral.',
  },
  scoreTrend: [...(data.scoreTrend ?? []).slice(1), { label: '28 nov', score: 61 }],
  episode: {
    alertNumber: 2,
    openedAtLabel: '27 nov, 2:10 p.m.',
    daysOpen: 2,
    previousAtLabel: '27 nov, 2:10 p.m.',
    previous: { dayLabel: '27 nov', score: data.metrics.crisisRiskScore, totalMentions: data.volume.totalMentions, negativeCount: data.volume.negativeCount },
    current: { dayLabel: '28 nov', score: 0.61, totalMentions: 64, negativeCount: 38 },
    peak: { score: 0.61, dayLabel: '28 nov' },
  },
};

// Cierre: el 30 terminó bajo el umbral; sale el 1 de diciembre a las 8 de la mañana.
const close: CrisisCloseRenderData = {
  agencyName: data.agencyName,
  agencyShortName: data.agencyShortName,
  closedAtLabel: '1 dic · 8:05 a.m. AST',
  openedAtLabel: '27 nov, 2:10 p.m.',
  daysOpen: 3,
  alertsSent: 3,
  closedDay: { dayLabel: '30 nov', score: 0.22, severity: 0.38, totalMentions: 56, negativeCount: 9 },
  peak: { score: 0.61, dayLabel: '28 nov' },
  threshold: 0.4,
  severityMin: 0.5,
  firstHeadline: data.editorial.headline,
  scoreTrend: [...(data.scoreTrend ?? []).slice(3), { label: '28 nov', score: 61 }, { label: '29 nov', score: 47 }, { label: '30 nov', score: 22 }],
  dashboardUrl: data.dashboardUrl,
};

// Aviso por un día ya cerrado: el día cruzó el umbral con menciones tardías y
// el correo sale a la mañana siguiente, con la nota que lo explica.
const closedDay: CrisisAlertRenderData = {
  ...data,
  detectedAtLabel: '28 nov · 8:05 a.m. AST',
  triggerDayClosed: true,
};

const outputs: Array<[string, string]> = [
  ['crisis-alert-preview.html', renderCrisisAlertHtml(data)],
  ['crisis-reaviso-preview.html', renderCrisisAlertHtml(followup)],
  ['crisis-dia-cerrado-preview.html', renderCrisisAlertHtml(closedDay)],
  ['crisis-cierre-preview.html', renderCrisisCloseHtml(close)],
];
for (const [name, html] of outputs) {
  const outPath = join(outDir, name);
  writeFileSync(outPath, html, 'utf-8');
  console.log(`Written: ${outPath}`);
  console.log(`Preview: http://localhost:3000/emails/${name}`);
}
