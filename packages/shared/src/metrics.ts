/**
 * Single source of truth para las métricas compuestas del scorecard:
 *   NSS, Brand Health Index, Crisis Risk, Polarization Index,
 *   Engagement Rate / Velocity, Amplification Rate, Reputation Momentum,
 *   Volume Anomaly z-score.
 *
 * Antes vivían solo en infra/lambda/metrics-calculator/index.ts (cálculo
 * diario en zona AST). El scorecard del dashboard necesita las mismas
 * fórmulas evaluadas sobre la **ventana del period del usuario**, no solo
 * sobre el día calendario "hoy". Mover las fórmulas aquí permite:
 *   - lambda metrics-calculator sigue corriendo cada 10 min y produce
 *     un snapshot por día por agencia (sin cambio de comportamiento)
 *   - /api/eco-data y /api/ai/metric-insight las usan con ventana
 *     arbitraria [startYmd, endYmd]
 *
 * El módulo no importa el SDK de Bedrock ni Drizzle — sólo Postgres mínimo
 * via `PgClientLike` (mismo shape que ya define `aggregations/sentiment-report.ts`).
 *
 * V5 (oct-2026, re-backtest post-quiebre del 20-abr-2026):
 *   - UN solo universo: los índices se calculan sobre las menciones
 *     pertinentes (sin duplicados, pertinencia NLP ≠ 'baja'), las mismas que
 *     se cuentan y se abren en el producto.
 *   - Brand Health con los componentes de la PROPIA ventana (antes tomaba NSS,
 *     engagement y alcance de los 30 días previos) y el alcance continuo.
 *   - Riesgo de crisis sin el término de relevancia (sumaba un piso fijo de
 *     0.15–0.20), severidad mitad absoluta y mitad contra lo usual de la
 *     agencia, y velocidad medida sobre las NEGATIVAS.
 *   - Polarización real: que haya dos bandos, no cuánta opinión hay.
 *   - Una ventana con menos de MIN_WINDOW_MENTIONS menciones no publica índices.
 */

import type { PgClientLike } from './aggregations/sentiment-report';
import { loadAgencyCoverage } from './coverage';
import { SENTIMENT_SERIES_START } from './dates';
import { universeFilterSql, type UniverseOptions } from './universe';

// ============================================================
// Tipos
// ============================================================

/** Conteos y sumas brutas de mentions sobre una ventana arbitraria. */
export interface DailyAggregates {
  totalMentions: number;
  positiveCount: number;
  neutralCount: number;
  negativeCount: number;
  highPertinenceCount: number;
  /**
   * Menciones con pertinencia 'alta' o 'media'. V4 lo usaba como denominador
   * de la severidad de crisis para que el ruido de pertinencia baja no la
   * diluyera; desde V5 el universo entero ya excluye la pertinencia baja, así
   * que se conserva solo como dato informativo.
   */
  relevantMentionsCount: number;
  /** Negativas dentro de relevantMentionsCount (informativo). */
  relevantNegativeCount: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalReach: number;
  totalImpact: number;
  totalEngagementScore: number;
}

/** Una fila de daily_metric_snapshots usada como historia para rolling stats. */
export interface HistoricalSnapshot {
  date: string;
  totalMentions: number;
  negativeCount: number;
  nss: number | null;
  totalReach: number;
  totalEngagementScore: number;
  engagementRate: number | null;
}

/** Resultado de `calculateMetrics`. Match exacto del shape antiguo del lambda. */
export interface ComputedMetrics {
  nss: number | null;
  brandHealthIndex: number | null;
  reputationMomentum: number | null;
  engagementRate: number | null;
  amplificationRate: number | null;
  engagementVelocity: number | null;
  crisisRiskScore: number | null;
  volumeAnomalyZscore: number | null;
  nss7d: number | null;
  nss30d: number | null;
  polarizationIndex: number | null;
  crisisSeverity: number | null;
  crisisVelocity: number | null;
  /** Retirado en V5 (era un piso fijo del riesgo de crisis); siempre null. */
  crisisRelevance: number | null;
  crisisConfidence: number | null;
  /** Proporción de negativas de la ventana (0–1). */
  crisisNegShare: number | null;
  /** Proporción de negativas de lo usual de la agencia: los hasta 30 días previos (0–1). */
  crisisBaselineNegShare: number | null;
}

/** Menciones mínimas para publicar los índices de una ventana. */
export const MIN_WINDOW_MENTIONS = 20;

/** Desde este % de negativas la velocidad de crisis cuenta entera aunque no supere «lo usual» (V5.1). */
const MAJORITY_NEGATIVE_SHARE = 0.5;

/** Puntos de % de negativas sobre «lo usual» en que la velocidad de crisis llega a contar entera (V5.2). */
const VELOCITY_RAMP_SHARE = 0.06;

/** Snapshots de historia que cargan los loaders: 30 para «lo usual» y la velocidad, 90 para la referencia larga (V5.3). */
export const HISTORY_DAYS = 90;

/** Días de la historia corta: «lo usual» reciente, la velocidad de crisis, el z de volumen y el de engagement. */
const SHORT_HISTORY_DAYS = 30;

/** Puntos de % de negativas en que los últimos 30 días superan la referencia larga para dejar de ser «lo usual» (V5.3). */
const USUAL_SHIFT_SHARE = 0.05;

// ============================================================
// Utilidades
// ============================================================

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const avg = average(values);
  const squaredDiffs = values.map((v) => (v - avg) ** 2);
  return Math.sqrt(average(squaredDiffs));
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function ymdOf(date: string | Date): string {
  return typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10);
}

/**
 * Referencia larga de «lo usual» (V5.3): proporción de negativas de los hasta
 * HISTORY_DAYS snapshots previos desde el quiebre de serie, con el peso de
 * cada día topado en la mediana de menciones diarias. Sin el tope, los días de
 * crisis (de mucho volumen) la dominan y la crisis vuelve a ser lo usual. null
 * con menos de 7 días.
 */
export function longUsualNegShare(history: HistoricalSnapshot[]): number | null {
  const days = history
    .slice(0, HISTORY_DAYS)
    .filter((h) => ymdOf(h.date) >= SENTIMENT_SERIES_START);
  if (days.length < 7) return null;
  const volumes = days.filter((h) => h.totalMentions > 0).map((h) => h.totalMentions).sort((a, b) => a - b);
  if (volumes.length === 0) return null;
  const mid = Math.floor(volumes.length / 2);
  const cap = volumes.length % 2 ? volumes[mid] : (volumes[mid - 1] + volumes[mid]) / 2;
  let weight = 0;
  let negatives = 0;
  for (const h of days) {
    if (h.totalMentions <= 0) continue;
    const w = Math.min(h.totalMentions, cap);
    weight += w;
    negatives += (w * h.negativeCount) / h.totalMentions;
  }
  return weight > 0 ? negatives / weight : null;
}

/** «Lo usual» contra lo que se mide el riesgo de crisis de una ventana. */
export interface CrisisBaseline {
  /** Proporción de negativas de lo usual (0–1), sin redondear. */
  negShare: number;
  /** 'corta': los hasta 30 días previos. 'larga': la referencia de hasta 90 (V5.3). */
  kind: 'corta' | 'larga';
  /** Primer y último día (YYYY-MM-DD) de los snapshots que forman la base. */
  fromYmd: string;
  toYmd: string;
  /** Snapshots (días) que forman la base. */
  days: number;
}

/**
 * Qué «lo usual» usa `calculateMetrics` para el riesgo de crisis, y de qué
 * días sale. Es la MISMA decisión de V5.3 (no una copia: `calculateMetrics`
 * llama a esta función), expuesta para poder rotularla. Sin rótulo, DF pasaba
 * de 0.291 Elevado a 30 días a 0.958 Crisis a 90 (8-dic-2026) sin que se viera
 * que la primera se medía contra 44.1 % de negativas (referencia larga) y la
 * segunda contra 24.2 % (los 30 días previos, de antes de su crisis).
 * `history` va del día más reciente al más antiguo. null con menos de 7 días.
 */
export function crisisBaselineOf(history: HistoricalSnapshot[]): CrisisBaseline | null {
  const short = history.slice(0, SHORT_HISTORY_DAYS);
  const histMentions = sum(short.map((h) => h.totalMentions));
  const histNegatives = sum(short.map((h) => h.negativeCount));
  const recentNegShare = short.length >= 7 && histMentions > 0 ? histNegatives / histMentions : null;
  if (recentNegShare == null) return null;
  const longNegShare = longUsualNegShare(history);
  const useLong = longNegShare != null && recentNegShare - longNegShare > USUAL_SHIFT_SHARE;
  const days = useLong
    ? history.slice(0, HISTORY_DAYS).filter((h) => ymdOf(h.date) >= SENTIMENT_SERIES_START)
    : short;
  const ymds = days.map((h) => ymdOf(h.date)).sort();
  return {
    negShare: useLong ? (longNegShare as number) : recentNegShare,
    kind: useLong ? 'larga' : 'corta',
    fromYmd: ymds[0],
    toYmd: ymds[ymds.length - 1],
    days: days.length,
  };
}

// ============================================================
// Núcleo: calculateMetrics (idéntico al del lambda original)
// ============================================================

/**
 * Computa las métricas compuestas a partir de los aggregates del periodo y
 * la historia de snapshots previos. Idéntica al algoritmo de
 * `infra/lambda/metrics-calculator/index.ts:calculateMetrics`; cualquier
 * cambio aquí debe ir acompañado de re-backtest.
 */
export function calculateMetrics(
  agg: DailyAggregates,
  history: HistoricalSnapshot[],
  windowDays = 1,
): ComputedMetrics {
  const { totalMentions, positiveCount, negativeCount, highPertinenceCount } = agg;
  const { totalLikes, totalComments, totalShares, totalReach, totalEngagementScore } = agg;

  if (totalMentions === 0) {
    return {
      nss: null,
      brandHealthIndex: null,
      reputationMomentum: null,
      engagementRate: null,
      amplificationRate: null,
      engagementVelocity: null,
      crisisRiskScore: null,
      volumeAnomalyZscore: null,
      nss7d: null,
      nss30d: null,
      polarizationIndex: null,
      crisisSeverity: null,
      crisisVelocity: null,
      crisisRelevance: null,
      crisisConfidence: null,
      crisisNegShare: null,
      crisisBaselineNegShare: null,
    };
  }

  // #1 NSS
  const nss = ((positiveCount - negativeCount) / totalMentions) * 100;

  const nssValues = history.slice(0, SHORT_HISTORY_DAYS).filter((h) => h.nss != null).map((h) => h.nss!);
  const nss7d = nssValues.length > 0
    ? average(nssValues.slice(0, Math.min(7, nssValues.length)))
    : null;
  const nss30d = nssValues.length > 0
    ? average(nssValues.slice(0, Math.min(30, nssValues.length)))
    : null;

  // #3 Reputation Momentum
  const nss7dAgo = nssValues.length >= 7
    ? nssValues[6]
    : (nssValues.length > 0 ? nssValues[nssValues.length - 1] : null);
  const reputationMomentum = nss7dAgo != null ? nss - nss7dAgo : null;

  // #6 Engagement Rate
  const totalInteractions = totalLikes + totalComments + totalShares;
  const engagementRate = totalReach > 0
    ? (totalInteractions / totalReach) * 100
    : null;

  // #8 Amplification Rate
  const amplificationRate = totalInteractions > 0
    ? (totalShares / totalInteractions) * 100
    : null;

  // #10 Engagement Velocity (z-score sobre 30d)
  const avgEngToday = totalEngagementScore / totalMentions;
  const engPerMentionHistory = history
    .slice(0, SHORT_HISTORY_DAYS)
    .filter((h) => h.totalMentions > 0)
    .map((h) => h.totalEngagementScore / h.totalMentions);
  let engagementVelocity: number | null = null;
  if (engPerMentionHistory.length >= 7) {
    const m = average(engPerMentionHistory);
    const s = stddev(engPerMentionHistory);
    engagementVelocity = s > 0 ? (avgEngToday - m) / s : 0;
  }

  // #2 BHI V5 (oct-2026): los cuatro componentes salen de la PROPIA ventana.
  // V2 tomaba el NSS, el engagement y el alcance de los 30 días PREVIOS, así
  // que en una ventana de 7 días ~85% del índice era historia y podía subir
  // mientras el NSS de la ventana bajaba (SGPR: 7 de 13 semanas en contra).
  //   NSS normalizado 0–1                                     · 0.40
  //   engagement = interacciones / alcance, tope 5%            · 0.25
  //   alcance: amplifica el tono, continuo                     · 0.20
  //   proporción de pertinencia alta                           · 0.15
  // El alcance ya no es un escalón de 3 niveles del signo del NSS: un alcance
  // grande empuja el componente en la dirección del NSS y en proporción a él
  // (NSS 0 → 0.5). Se escala a 30 días para que 7D y 30D compartan escala.
  const nssNormalized = (nss + 100) / 200;
  const engNormalized = engagementRate != null ? Math.min(engagementRate / 5.0, 1.0) : 0.5;
  const reach30 = totalReach * 30 / Math.max(1, windowDays);
  const reachMagnitude = reach30 > 0 ? clamp01(Math.log10(reach30) / 7) : 0;
  const reachNormalized = (1 + (nss / 100) * reachMagnitude) / 2;
  const pertinenceRatio = highPertinenceCount / totalMentions;

  const brandHealthIndex = nssNormalized * 0.40
    + engNormalized * 0.25
    + reachNormalized * 0.20
    + pertinenceRatio * 0.15;

  // #22 Volume Anomaly z-score. La historia es POR DÍA; cuando la ventana del
  // usuario abarca varios días, `totalMentions` es una SUMA de N días y
  // compararla contra medias por-día disparaba volZ → crisisVelocity saturaba a
  // 1.0 en cualquier vista 1M/1A (inflaba el Crisis Score windowed con un +0.30
  // espurio). Normalizamos a tasa por-día. windowDays=1 (lambda diario / alert
  // gate) deja el cálculo idéntico — cambio acotado al recálculo del dashboard.
  const volumeHistory = history.slice(0, SHORT_HISTORY_DAYS).map((h) => h.totalMentions);
  let volumeAnomalyZscore: number | null = null;
  if (volumeHistory.length >= 7) {
    const avgVol = average(volumeHistory);
    const stdVol = stddev(volumeHistory);
    const volPerDay = windowDays > 1 ? totalMentions / windowDays : totalMentions;
    volumeAnomalyZscore = stdVol > 0 ? (volPerDay - avgVol) / stdVol : 0;
  }

  // #21 Crisis Risk — V5 (oct-2026, re-backtest post-quiebre).
  //
  // V4 = (0.5·severidad + 0.3·velocidad + 0.2·relevancia)·confianza. Medido
  // sobre ventanas de 7 días desde el 20-abr-2026:
  //   - la relevancia (pertinencia alta / 0.5) satura casi siempre, así que
  //     sumaba un piso fijo de 0.15–0.20: Gobernadora no bajó de «Elevado» en
  //     ninguna semana; AAA y SGPR pasaron ~85% de las semanas en Alerta/Crisis;
  //   - la severidad era el % de negativas reescalado (r 0.93–0.99), así que
  //     una agencia siempre criticada (AAA) vivía en crisis;
  //   - la velocidad medía picos de VOLUMEN total: una gira con mucha prensa
  //     favorable subía el riesgo.
  // V5:
  //   severidad = ½ absoluta (negativas / 0.7)
  //             + ½ contra lo usual ((negativas − negativas de los hasta 30
  //               días previos) / 0.25: 25 puntos sobre lo usual satura)
  //   velocidad = z de las NEGATIVAS por día contra los 30 días previos / 3
  //               (desviación mínima 1 para que un historial plano no dispare),
  //               multiplicado por una rampa: 0 si la ventana no es más negativa
  //               que lo usual, lineal hasta 1 a 6 puntos sobre lo usual, y 1
  //               si ya es mayoritariamente negativa (≥50%) (V5.1 gate, V5.2 rampa)
  //   riesgo    = confianza · (0.5·severidad + 0.5·velocidad)
  // V5.1: la velocidad cuenta negativas ABSOLUTAS, así que un post viral con
  // 10× los comentarios (DDEC 27-oct: 155 menciones, 12 negativas = 7.7%, bajo
  // lo usual 9%, NSS +17) saturaba la velocidad en 1.0 y el índice subía a 0.53
  // (Alerta) con severidad 0.055. Un aumento de negativas que solo acompaña al
  // volumen, sin que la conversación se vuelva más negativa, no es crisis.
  // La excepción ≥50% protege a las agencias críticas por naturaleza: AAA vive
  // en ~70% de negativas, así que «bajo lo usual» incluía su semana del 9–15
  // jun (460 menciones, 254 negativas = 55% vs 69% usual; Crisis 0.70) y con el
  // gate solo habría pasado a Normal 0.20. El 50% es un criterio, no una medida.
  // Backtest (ventanas 1D y 7D desde 20-abr, 3 agencias): DDEC/Gobernadora se
  // corrigen igual que con el gate simple; AAA 0 cambios en 7D.
  // Efecto (7D, post-quiebre): semanas en Normal DDEC 29→74%, Gobernadora
  // 0→78%, AAA 0→67%; los mismos eventos siguen arriba (26-may DDEC, 5-may
  // Gobernadora, 17-jun y 11-ago AAA, 17-jul SGPR).
  // V5.2 (29-oct): el gate de V5.1 era binario: apenas sobre lo usual daba la
  // velocidad entera. DDEC 28-oct (160 menciones, 134 comentarios de Facebook de
  // un solo post, 20 negativas = 12.5% vs 10.5% usual; unas 12 de las 20 eran
  // quejas por la dirección o los guantes del negocio, no por la agencia) subía
  // a 0.56 (Alerta) con severidad 0.13. La rampa de 6 puntos lo deja en 0.23
  // (Normal). El ancho es un criterio, no una medida: 5 puntos lo dejaba en 0.26
  // (Elevado) y 10 apagaba semanas reales de Gobernadora (22–27-jul).
  // Backtest (816 ventanas 7D y 460 de 1 día desde 20-abr, 5 agencias): 13
  // cambios de banda en cada tipo; los eventos grandes no cambian; se pierden 4
  // Alertas en 7D (DDEC 18–21-jun: 48% de negativas vs 45–47% usual, <50%) y 5
  // en 1D, todas a 2–5 puntos sobre lo usual.
  //
  // V5.3 (29-oct): una crisis sostenida se volvía «lo usual». DF lleva desde
  // el 28-sep entre 55 y 75% de negativas; a los 30 días «lo usual» era 65% y
  // la ventana 24–28-oct (55%) salía «más tranquila que lo usual»: severidad
  // relativa 0, velocidad 0 (el volumen ya bajaba) y riesgo 0.20 (Normal), con
  // un techo de ~0.25 por mucho que siguiera la crisis. Ahora, si los últimos
  // 30 días están más de 5 puntos por encima de la referencia larga (90 días
  // desde el quiebre de serie, cada día con su peso topado en la mediana de
  // menciones para que los días de crisis, de mucho volumen, no la dominen),
  // lo usual es la referencia larga. DF 24–28-oct: lo usual 65% → 38%, riesgo
  // 0.20 → 0.36; 7D al 28-oct 0.22 → 0.45 (Alerta).
  // Backtest con esta función (813 ventanas 7D y 459 de 1 día desde 20-abr, 5
  // agencias): 48 y 30 cambios de banda, todos hacia arriba. DF 14 / 19; DDEC
  // 32 / 10, todos en su choque de mayo–julio (vuelven las Alertas del
  // 18–24-jun que V5.2 había perdido por lo usual inflado); AAA 1 / 0;
  // Gobernadora 1 / 1; SGPR 0.
  // DDEC 28-oct sigue en 0.23. Con 3 puntos cambiaban 50 / 34 (AAA 4); con 8,
  // 43 / 29. El umbral es un criterio, no una medida.
  //
  // Las bandas no cambian: NORMAL <0.25 · ELEVADO <0.40 · ALERTA <0.60 · CRISIS.
  const negShare = negativeCount / totalMentions;
  const crisisHistory = history.slice(0, SHORT_HISTORY_DAYS);
  const baselineNegShare = crisisBaselineOf(history)?.negShare ?? null;
  const severityAbs = Math.min(negShare / 0.7, 1.0);
  const severityRel = baselineNegShare != null ? clamp01((negShare - baselineNegShare) / 0.25) : 0;
  const crisisSeverity = baselineNegShare != null ? 0.5 * severityAbs + 0.5 * severityRel : severityAbs;
  let crisisVelocity = 0;
  // Sin baseline (historia insuficiente) no hay «lo usual» contra qué comparar:
  // se conserva el comportamiento V5 y la velocidad no se condiciona.
  const velocityRamp =
    baselineNegShare == null || negShare >= MAJORITY_NEGATIVE_SHARE
      ? 1
      : clamp01((negShare - baselineNegShare) / VELOCITY_RAMP_SHARE);
  if (crisisHistory.length >= 7 && velocityRamp > 0) {
    const negHistory = crisisHistory.map((h) => h.negativeCount);
    const negPerDay = windowDays > 1 ? negativeCount / windowDays : negativeCount;
    const zNeg = (negPerDay - average(negHistory)) / Math.max(stddev(negHistory), 1);
    crisisVelocity = clamp01(zNeg / 3) * velocityRamp;
  }
  const crisisConfidence: number = totalMentions > 1 ? Math.min(Math.log10(totalMentions) / 2, 1.0) : 0;
  const crisisRiskScore: number = (0.5 * crisisSeverity + 0.5 * crisisVelocity) * crisisConfidence;

  // Polarization Index V5: que haya DOS bandos. 0 = una sola postura (o todo
  // neutral); 100 = mitad a favor y mitad en contra, sin neutrales. La V1,
  // (pos+neg)/total, medía cuánta opinión hay y con casi cero positivas era el
  // % de negativas otra vez (r 0.94–1.00).
  const polarizationIndex = (2 * Math.min(positiveCount, negativeCount) / totalMentions) * 100;

  return {
    nss: round(nss),
    brandHealthIndex: round(brandHealthIndex),
    reputationMomentum: reputationMomentum != null ? round(reputationMomentum) : null,
    engagementRate: engagementRate != null ? round(engagementRate) : null,
    amplificationRate: amplificationRate != null ? round(amplificationRate) : null,
    engagementVelocity: engagementVelocity != null ? round(engagementVelocity, 3) : null,
    crisisRiskScore: round(crisisRiskScore ?? 0, 3),
    volumeAnomalyZscore: volumeAnomalyZscore != null ? round(volumeAnomalyZscore) : null,
    nss7d: nss7d != null ? round(nss7d) : null,
    nss30d: nss30d != null ? round(nss30d) : null,
    polarizationIndex: round(polarizationIndex),
    crisisSeverity: round(crisisSeverity, 3),
    crisisVelocity: round(crisisVelocity, 3),
    crisisRelevance: null,
    crisisConfidence: round(crisisConfidence, 3),
    crisisNegShare: round(negShare, 3),
    crisisBaselineNegShare: baselineNegShare != null ? round(baselineNegShare, 3) : null,
  };
}

// ============================================================
// Loader para una ventana arbitraria [startYmd, endYmd]
// ============================================================

/**
 * Devuelve los aggregates de la ventana `[startYmd, endYmd]` (inclusivos, en
 * TZ Puerto Rico) sumando sobre la tabla mentions. Misma semántica de fechas
 * que `buildSentimentReport` — el endpoint llama a `closedWindowYmdInTZ`
 * para obtener los bordes — y, desde V5, el mismo universo pertinente.
 *
 * `opts` (universe.ts): por defecto el universo histórico (`NULL o <> 'baja'`);
 * `{ strictUniverse: true }` aplica el de v1 (`alta`/`media`). Las fórmulas de
 * este módulo NO cambian: solo cambia qué filas entran a los conteos.
 */
export async function loadAggregatesForWindow(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: UniverseOptions,
): Promise<DailyAggregates> {
  const result = await client.query<{
    total_mentions: number | string;
    positive_count: number | string;
    neutral_count: number | string;
    negative_count: number | string;
    high_pertinence_count: number | string;
    relevant_mentions_count: number | string;
    relevant_negative_count: number | string;
    total_likes: number | string;
    total_comments: number | string;
    total_shares: number | string;
    total_reach: number | string;
    total_impact: number | string;
    total_engagement_score: number | string;
  }>(
    `SELECT
       COUNT(*)::int AS total_mentions,
       COUNT(*) FILTER (WHERE COALESCE(nlp_sentiment, bw_sentiment) IN ('positivo','positive'))::int AS positive_count,
       COUNT(*) FILTER (WHERE COALESCE(nlp_sentiment, bw_sentiment) IN ('neutral'))::int AS neutral_count,
       COUNT(*) FILTER (WHERE COALESCE(nlp_sentiment, bw_sentiment) IN ('negativo','negative'))::int AS negative_count,
       COUNT(*) FILTER (WHERE nlp_pertinence = 'alta')::int AS high_pertinence_count,
       COUNT(*) FILTER (WHERE nlp_pertinence IN ('alta','media'))::int AS relevant_mentions_count,
       COUNT(*) FILTER (WHERE nlp_pertinence IN ('alta','media') AND COALESCE(nlp_sentiment, bw_sentiment) IN ('negativo','negative'))::int AS relevant_negative_count,
       COALESCE(SUM(likes), 0)::int AS total_likes,
       COALESCE(SUM(comments), 0)::int AS total_comments,
       COALESCE(SUM(shares), 0)::int AS total_shares,
       COALESCE(SUM(reach_estimate), 0)::bigint AS total_reach,
       COALESCE(SUM(impact), 0)::float AS total_impact,
       COALESCE(SUM(engagement_score), 0)::float AS total_engagement_score
     FROM mentions
     WHERE agency_id = $1
       ${universeFilterSql(opts)}
       AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
       AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date`,
    [agencyId, startYmd, endYmd],
  );

  const row = result.rows[0];
  return {
    totalMentions: Number(row.total_mentions),
    positiveCount: Number(row.positive_count),
    neutralCount: Number(row.neutral_count),
    negativeCount: Number(row.negative_count),
    highPertinenceCount: Number(row.high_pertinence_count),
    relevantMentionsCount: Number(row.relevant_mentions_count),
    relevantNegativeCount: Number(row.relevant_negative_count),
    totalLikes: Number(row.total_likes),
    totalComments: Number(row.total_comments),
    totalShares: Number(row.total_shares),
    totalReach: Number(row.total_reach),
    totalImpact: Number(row.total_impact),
    totalEngagementScore: Number(row.total_engagement_score),
  };
}

/**
 * Devuelve los últimos HISTORY_DAYS snapshots diarios ESTRICTAMENTE PREVIOS a
 * `startYmd` (los 30 más recientes son la historia corta; los 90, la
 * referencia larga de «lo usual»). Usado como historia para BHI/Crisis/EngagementVelocity sobre
 * una ventana del usuario.
 *
 * Solo desde el inicio de la cobertura continua de la agencia (coverage.ts):
 * los snapshots anteriores existen pero en 0, porque todavía no se
 * recolectaba, y como historia hacían que cualquier día con negativas
 * pareciera una crisis.
 */
export async function loadHistoryBeforeWindow(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
): Promise<HistoricalSnapshot[]> {
  const { startYmd: coverageStart } = await loadAgencyCoverage(client, agencyId);
  const result = await client.query<{
    date: string | Date;
    total_mentions: number | string;
    negative_count: number | string;
    nss: number | string | null;
    total_reach: number | string;
    total_engagement_score: number | string;
    engagement_rate: number | string | null;
  }>(
    `SELECT date, total_mentions, negative_count, nss, total_reach,
            total_engagement_score, engagement_rate
       FROM daily_metric_snapshots
      WHERE agency_id = $1 AND date < $2::date
        AND ($3::date IS NULL OR date >= $3::date)
      ORDER BY date DESC
      LIMIT ${HISTORY_DAYS}`,
    [agencyId, startYmd, coverageStart],
  );

  return result.rows.map((r) => ({
    date: typeof r.date === 'string' ? r.date : (r.date as Date).toISOString().slice(0, 10),
    totalMentions: Number(r.total_mentions),
    negativeCount: Number(r.negative_count),
    nss: r.nss != null ? Number(r.nss) : null,
    totalReach: Number(r.total_reach),
    totalEngagementScore: Number(r.total_engagement_score),
    engagementRate: r.engagement_rate != null ? Number(r.engagement_rate) : null,
  }));
}

/** Resultado de `loadMetricsForWindow` — incluye totales para que el caller no tenga que re-querear. */
export interface WindowMetrics extends ComputedMetrics {
  totals: {
    total: number;
    positive: number;
    neutral: number;
    negative: number;
  };
  totalReach: number;
  /** Suma de engagement_score del periodo (para la velocidad % vs período anterior). */
  totalEngagementScore: number;
  /** engagement_score promedio por mención del periodo, o null si no hay menciones.
   *  Es el insumo de `formatVelocity` (cambio % vs la misma medida del período previo). */
  engagementPerMention: number | null;
  /** «Lo usual» contra lo que se midió el riesgo de crisis (null sin historia suficiente). */
  crisisBaseline: CrisisBaseline | null;
  /** true cuando la ventana tiene menciones pero menos de MIN_WINDOW_MENTIONS:
   *  los índices vienen en null («muestra insuficiente»), los totales no. */
  lowSample: boolean;
}

/**
 * Single source of truth para "estado actual de las métricas compuestas en
 * una ventana arbitraria del period del usuario". Combina
 * `loadAggregatesForWindow` + `loadHistoryBeforeWindow` + `calculateMetrics`.
 */
export async function loadMetricsForWindow(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: UniverseOptions,
): Promise<WindowMetrics> {
  const [agg, history] = await Promise.all([
    loadAggregatesForWindow(client, agencyId, startYmd, endYmd, opts),
    loadHistoryBeforeWindow(client, agencyId, startYmd),
  ]);
  // Días inclusivos de la ventana, para normalizar la velocidad de crisis y el
  // z-score de volumen a tasa por-día (ver calculateMetrics #22).
  const dayMs = 86400000;
  const windowDays = Math.max(
    1,
    Math.round((Date.parse(endYmd + 'T00:00:00Z') - Date.parse(startYmd + 'T00:00:00Z')) / dayMs) + 1,
  );
  // Con menos de MIN_WINDOW_MENTIONS los índices no se publican: con 5
  // menciones una sola negativa mueve el NSS 20 puntos.
  const lowSample = agg.totalMentions > 0 && agg.totalMentions < MIN_WINDOW_MENTIONS;
  const metrics = lowSample ? calculateMetrics({ ...agg, totalMentions: 0 }, history, windowDays) : calculateMetrics(agg, history, windowDays);
  return {
    ...metrics,
    lowSample,
    crisisBaseline: crisisBaselineOf(history),
    totals: {
      total: agg.totalMentions,
      positive: agg.positiveCount,
      neutral: agg.neutralCount,
      negative: agg.negativeCount,
    },
    totalReach: agg.totalReach,
    totalEngagementScore: agg.totalEngagementScore,
    engagementPerMention: agg.totalMentions > 0 ? agg.totalEngagementScore / agg.totalMentions : null,
  };
}
