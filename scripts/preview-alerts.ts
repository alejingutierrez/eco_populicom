/**
 * Preview local del template de ALERTA simple («Primera plana», dic 2026) en
 * sus dos variantes:
 *  - alerta de regla sobre una mención (eco-alerts): el titular es el hecho de
 *    la mención y el nombre de la regla pasa a ser un dato.
 *  - alerta de umbral de métrica (eco-metrics-calculator): titular con la
 *    cifra, franja de cifras y medidor contra el umbral.
 *
 * Uso: tsx scripts/preview-alerts.ts
 *      → escribe apps/web/public/emails/alert-rule-preview.html
 *      →         apps/web/public/emails/metric-alert-preview.html
 */

import { renderSimpleAlertHtml } from '../packages/shared/src/email/render-simple-alert.ts';
import { formatMetric } from '../packages/shared/src/format/metrics-display.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SAMPLE_AGENCY, mockImage } from './lib/preview-sample.ts';

const repoRoot = join(__dirname, '..');
const outDir = join(repoRoot, 'apps', 'web', 'public', 'emails');

// ------------------------------------------------------------
// Variante 1 — alerta de regla sobre una mención (proporción negativa)
// ------------------------------------------------------------
// Como la arma eco-alerts: `summary` es el resumen de la mención (su primera
// oración es el titular y el resto, la bajada) y `leadHtml` dice por qué
// saltó la regla.

const ruleAlertHtml = renderSimpleAlertHtml({
  agencyName: SAMPLE_AGENCY.agencyName,
  agencyShortName: SAMPLE_AGENCY.agencyShortName,
  ruleName: 'Negativa de pertinencia alta',
  detectedAtLabel: '4 dic, 10:12 a.m. AST',
  summary:
    'Abogada dice en Radio Isla que el comité de transición de LUMA pudo incumplir la Ley 29-2009. La licenciada Anibelle Sloan planteó que el comité que nombró la gobernadora es distinto al que establece la ley de alianzas público-privadas.',
  leadHtml:
    'En las últimas <strong>6 horas</strong>, <strong>9 de 24</strong> menciones fueron negativas (<strong>38%</strong>), sobre el umbral configurado de 30%. Esta es la más reciente.',
  facts: [
    { label: 'Proporción negativa', value: '38%', tone: 'neg', mono: true },
    { label: 'Umbral configurado', value: '≥ 30%', mono: true },
    { label: 'Ventana', value: '6 h', mono: true },
    { label: 'Sentimiento', value: 'Negativo', tone: 'neg', swatch: true },
    { label: 'Tópicos', value: 'Energía y Agua' },
    { label: 'Emociones', value: 'preocupación · desconfianza' },
  ],
  mention: {
    sourceLabel: 'Radio Isla',
    networkLabel: 'Instagram',
    title: null,
    snippet:
      'La licenciada Anibelle Sloan advirtió que la gobernadora Jenniffer González pudo incumplir la Ley 29-2009 al nombrar un Comité de Transición Energética distinto al que establece la legislación de alianzas público-privadas…',
    url: 'https://www.instagram.com/p/ejemplo',
    publishedAtLabel: '4 dic, 9:58 a.m. AST',
    // En producción: la imagen adjunta del post (resolved_image_url).
    imageUrl: mockImage(144, 144, 'foto'),
  },
  dashboardUrl: `https://citizenecho.com/dashboard?agency=${SAMPLE_AGENCY.slug}`,
});

const rulePath = join(outDir, 'alert-rule-preview.html');
writeFileSync(rulePath, ruleAlertHtml, 'utf8');
console.log(`Preview escrito: ${rulePath}`);

// ------------------------------------------------------------
// Variante 2 — alerta de umbral de métrica (indicador de crisis ≥ 40%)
// ------------------------------------------------------------
// Con el nombre largo del DDEC, para ver la franja de edición con una agencia
// que no cabe en una línea.

const crisisVal = formatMetric('crisis', 0.47).value ?? '—';
const crisisThr = formatMetric('crisis', 0.40).value ?? '—';

const metricAlertHtml = renderSimpleAlertHtml({
  agencyName: 'Departamento de Desarrollo Económico y Comercio',
  agencyShortName: 'DDEC',
  ruleName: 'Indicador de crisis sobre el umbral',
  variant: 'metric',
  detectedAtLabel: '7 dic, 6:10 a.m. AST',
  leadHtml:
    `La métrica <strong>Indicador de crisis</strong> alcanzó <strong>${crisisVal}</strong> en la evaluación diaria del 7 dic, cruzando el umbral configurado (≥ ${crisisThr}).`,
  metric: { key: 'crisis', label: 'Indicador de crisis', valueLabel: crisisVal, thresholdLabel: crisisThr, comparator: 'gte' },
  gauge: {
    valueLabel: crisisVal,
    caption: `Indicador de crisis · umbral ≥ ${crisisThr}`,
    fraction: 0.47,
    thresholdFraction: 0.40,
    scaleStart: '0%',
    scaleEnd: '100%',
    thresholdLabel: `umbral ${crisisThr}`,
  },
  facts: [
    { label: 'Métrica', value: 'Indicador de crisis' },
    { label: 'Valor actual', value: crisisVal, tone: 'warn', mono: true },
    { label: 'Umbral configurado', value: `≥ ${crisisThr}`, mono: true },
    { label: 'Día evaluado', value: '7 dic', mono: true },
  ],
  dashboardUrl: 'https://citizenecho.com/dashboard?agency=ddecpr',
});

const metricPath = join(outDir, 'metric-alert-preview.html');
writeFileSync(metricPath, metricAlertHtml, 'utf8');
console.log(`Preview escrito: ${metricPath}`);
