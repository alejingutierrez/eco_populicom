/**
 * Aggregations compartidos entre el lambda eco-weekly-report (correo diario)
 * y el endpoint /api/overview (espejo del correo en el dashboard).
 *
 * Contiene las queries SQL de:
 *  - termómetro (totales por sentimiento) y delta vs ventana previa
 *  - tendencia diaria (neg/neu/pos por día)
 *  - tabla de tópicos: top 7 + "Otros tópicos (N)" + "Sin clasificar",
 *    con conteo principal (top-confidence dedup) y secundario
 *    (menciones donde el tópico aparece pero no es el primary).
 *
 * Sentimiento: COALESCE(nlp_sentiment, bw_sentiment) — fallback a Brandwatch
 * cuando NLP aún no clasificó.
 *
 * Filtro de fechas: la ventana se interpreta SIEMPRE en zona AST (America/
 * Puerto_Rico). Los strings 'YYYY-MM-DD' representan días calendario AST.
 * El SQL convierte cada `published_at` (stored as UTC) a su fecha AST con
 * `(published_at AT TIME ZONE 'America/Puerto_Rico')::date` y la compara
 * contra los bordes `$2::date`/`$3::date`. Match con el filtro que usa
 * `loadAggregatesForWindow` en `@eco/shared/metrics` — paridad byte-por-byte
 * entre Overview, Scorecard y correo. NOTA: no usar `$2::date AT TIME ZONE`
 * porque retorna `timestamp without TZ`, que Postgres compara asumiendo TZ
 * del servidor (UTC) → recorta/agrega 4h en los bordes (bug previo).
 */

import { addDaysYmd } from '../dates';
import { formatDayLabel } from '../format-period';
import { universeFilterSql, type UniverseOptions } from '../universe';

/**
 * Mínima interfaz del cliente PostgreSQL — la satisface tanto `pg.Client`
 * (lambda) como un wrapper liviano sobre el pool de Drizzle (web app).
 */
export interface PgClientLike {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * Etiquetas internas del módulo en inglés (negative/neutral/positive) para
 * matchear el shape que ya usa WeeklyAggregates y el LLM. NO se confunde con
 * el `Sentiment` global del paquete (en español: negativo/neutral/positivo)
 * que viven en `types.ts`.
 */
export type SentimentKey = 'negative' | 'neutral' | 'positive';

export interface SentimentTotals {
  negative: number;
  neutral: number;
  positive: number;
  total: number;
}

export interface DailyPoint {
  /** YYYY-MM-DD en TZ PR. */
  date: string;
  /** "mié 29" — etiqueta lista para chart o tabla. */
  dayLabel: string;
  negative: number;
  neutral: number;
  positive: number;
}

/**
 * Punto horario — usado por la tendencia del Overview cuando la ventana es de
 * UN solo día (chip "1D"). Con granularidad diaria ese caso rendía una sola
 * columna sin forma; a nivel de hora se ve el ciclo real del día.
 */
export interface HourlyPoint {
  /** "YYYY-MM-DD HH" en TZ PR — clave única del bucket. */
  hour: string;
  /** "14h" — etiqueta corta para el eje X. */
  hourLabel: string;
  /** YYYY-MM-DD en TZ PR del día al que pertenece la hora. */
  date: string;
  negative: number;
  neutral: number;
  positive: number;
}

export interface TopicTableRow {
  topic: string;
  /** "puentes · asfalto · drenaje" (top 3 subtopics). Vacío si la fila es agregada. */
  subtopics: string;
  /** Conteo principal: cada mención bajo su tópico de mayor confianza. */
  total: number;
  /**
   * Menciones donde el tópico aparece pero no como su top-confidence.
   * 0 para "Sin clasificar" (no aplica) y suma de los miembros para
   * "Otros tópicos (N)".
   */
  secondaryCount: number;
  negative: number;
  neutral: number;
  positive: number;
  /** True si la fila es la agregación de los tópicos fuera del top 7. */
  isOther?: boolean;
  /** True si la fila es la de menciones aún sin tópico. */
  isUnclassified?: boolean;
}

export interface SentimentReport {
  /** YYYY-MM-DD en TZ PR (inclusive). */
  periodStart: string;
  /** YYYY-MM-DD en TZ PR (inclusive). */
  periodEnd: string;
  totals: SentimentTotals;
  /** Totales de la ventana previa (misma duración) — para deltas de volumen. */
  prevTotals: SentimentTotals;
  /** % change de cada sentimiento vs la ventana previa de la misma duración. */
  deltaVsPrev: { negative: number; neutral: number; positive: number };
  /** Una entrada por día calendario en TZ PR, en orden cronológico. */
  dailySeries: DailyPoint[];
  /** Top 7 tópicos clasificados + "Otros tópicos (N)" si aplica + "Sin clasificar" si > 0. */
  topicsTable: TopicTableRow[];
}

const TOP_N_TOPICS = 7;

/**
 * Opciones del reporte. Extiende `UniverseOptions` (universe.ts), la ÚNICA
 * definición del universo del producto:
 *
 *  - `strictUniverse` (default FALSE): universo estricto de v1
 *    (`is_duplicate = false AND nlp_pertinence IN ('alta','media')`, NULL
 *    fuera). Apagado = comportamiento histórico, idéntico al anterior a v1.
 *  - `includeLowPertinence` (default FALSE): incluir 'baja'. El universo
 *    canónico de CONTEOS del producto es «menciones pertinentes» (decisión D2
 *    de la auditoría de consistencia 2026-08 — dashboard, modales y correos
 *    cuentan lo mismo). Desde V5 (oct-2026) las métricas compuestas
 *    (metrics.ts: NSS/BHI/crisis) se calculan sobre este mismo universo.
 */
export interface SentimentReportOptions extends UniverseOptions {}

// ============================================================
// Helpers
// ============================================================

/** Sentimiento crudo (`negativo`/`negative`/…) → llave interna; null si no se reconoce. */
export function normalizeSentiment(s: string | null): SentimentKey | null {
  if (!s) return null;
  const v = s.toLowerCase();
  if (v.startsWith('neg')) return 'negative';
  if (v.startsWith('pos')) return 'positive';
  if (v.startsWith('neu')) return 'neutral';
  return null;
}

function foldSentiments(rows: Array<{ s: string | null; c: number | string }>): {
  negative: number;
  neutral: number;
  positive: number;
} {
  const out = { negative: 0, neutral: 0, positive: 0 };
  for (const row of rows) {
    const s = normalizeSentiment(row.s);
    if (s) out[s] += Number(row.c);
  }
  return out;
}

function deltaPct(curr: number, prev: number): number {
  if (prev === 0) {
    if (curr === 0) return 0;
    return 100;
  }
  return ((curr - prev) / prev) * 100;
}

// ============================================================
// Query: totales por sentimiento (mismo SQL que weekly-report:464)
// ============================================================

async function loadTotals(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<{ negative: number; neutral: number; positive: number }> {
  const r = await client.query<{ s: string | null; c: number | string }>(
    `SELECT COALESCE(nlp_sentiment, bw_sentiment) AS s, COUNT(*)::int AS c
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
      GROUP BY 1`,
    [agencyId, startYmd, endYmd],
  );
  return foldSentiments(r.rows);
}

/**
 * Totales por sentimiento del universo canónico, exportado para que otros
 * endpoints (eco-data) cuenten EXACTAMENTE igual que el Overview y el correo.
 */
export async function loadSentimentTotals(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<SentimentTotals> {
  const t = await loadTotals(client, agencyId, startYmd, endYmd, opts);
  return { ...t, total: t.negative + t.neutral + t.positive };
}

// ============================================================
// Query: tendencia diaria (mismo SQL que weekly-report:492)
// ============================================================

async function loadDailySeries(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<DailyPoint[]> {
  const rows = await client.query<{ d: string; s: string | null; c: number | string }>(
    `SELECT to_char(published_at AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD') AS d,
            COALESCE(nlp_sentiment, bw_sentiment) AS s,
            COUNT(*)::int AS c
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
      GROUP BY 1, 2
      ORDER BY 1`,
    [agencyId, startYmd, endYmd],
  );

  // Pre-fill todos los días de la ventana (incluso si tienen 0 menciones)
  // para que el chart renderice bien sin gaps.
  const daily = new Map<string, { negative: number; neutral: number; positive: number }>();
  for (let cur = startYmd; cur <= endYmd; cur = addDaysYmd(cur, 1)) {
    daily.set(cur, { negative: 0, neutral: 0, positive: 0 });
  }
  for (const row of rows.rows) {
    const bucket = daily.get(row.d);
    if (!bucket) continue;
    const s = normalizeSentiment(row.s);
    if (s) bucket[s] += Number(row.c);
  }
  return Array.from(daily.entries()).map(([date, v]) => ({
    date,
    dayLabel: formatDayLabel(date),
    ...v,
  }));
}

/**
 * Serie HORARIA del mismo universo canónico que `loadDailySeries`. La usa el
 * Overview cuando la ventana seleccionada es de un solo día ("1D"): a nivel
 * diario esa ventana rendía un único punto sin forma, y el usuario no podía
 * ver el ciclo del día.
 *
 * Mismos bordes AST y mismo filtro de pertinencia que la serie diaria, así
 * que la suma de las horas cuadra exactamente con el total del termómetro.
 */
async function loadHourlySeries(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<HourlyPoint[]> {
  const rows = await client.query<{ h: string; s: string | null; c: number | string }>(
    `SELECT to_char(published_at AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD HH24') AS h,
            COALESCE(nlp_sentiment, bw_sentiment) AS s,
            COUNT(*)::int AS c
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
        AND (published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
      GROUP BY 1, 2
      ORDER BY 1`,
    [agencyId, startYmd, endYmd],
  );

  // Pre-fill las 24 horas de cada día de la ventana para que el chart no
  // tenga gaps y el eje X cubra el día completo aunque no haya menciones.
  const hourly = new Map<string, { date: string; negative: number; neutral: number; positive: number }>();
  for (let cur = startYmd; cur <= endYmd; cur = addDaysYmd(cur, 1)) {
    for (let h = 0; h < 24; h++) {
      hourly.set(`${cur} ${String(h).padStart(2, '0')}`, { date: cur, negative: 0, neutral: 0, positive: 0 });
    }
  }
  for (const row of rows.rows) {
    const bucket = hourly.get(row.h);
    if (!bucket) continue;
    const s = normalizeSentiment(row.s);
    if (s) bucket[s] += Number(row.c);
  }
  return Array.from(hourly.entries()).map(([hour, v]) => ({
    hour,
    hourLabel: `${hour.slice(11, 13)}h`,
    date: v.date,
    negative: v.negative,
    neutral: v.neutral,
    positive: v.positive,
  }));
}

/**
 * Serie horaria del universo canónico. Exportada para /api/overview (chip 1D).
 */
export async function loadHourlySentimentSeries(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<HourlyPoint[]> {
  return loadHourlySeries(client, agencyId, startYmd, endYmd, opts);
}

/**
 * Serie diaria del universo canónico, exportada para que eco-data construya
 * el TIMELINE de volumen con LA MISMA query que el Overview y el correo
 * (antes salía de daily_metric_snapshots — otra fuente, otro universo).
 */
export async function loadDailySentimentSeries(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<DailyPoint[]> {
  return loadDailySeries(client, agencyId, startYmd, endYmd, opts);
}

// ============================================================
// Query: tabla de tópicos con primaryCount + secondaryCount
// ============================================================

interface RawTopicRow {
  topic_id_key: number | string;
  topic: string;
  subtopics: string[] | null;
  primary_count: number | string;
  secondary_count: number | string;
  negative: number | string;
  neutral: number | string;
  positive: number | string;
}

async function loadTopicsTable(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  opts?: SentimentReportOptions,
): Promise<TopicTableRow[]> {
  // Estrategia (matchea weekly-report:734-823):
  //  - Cada mención cuenta UNA vez bajo su top-confidence topic (subquery con
  //    LIMIT 1 ordenando por confidence DESC NULLS LAST, topic_id ASC).
  //  - secondary_count = (multi-class total) - (primary_count). El multi-class
  //    total cuenta DISTINCT mentions que tocan ese topic_id sin importar
  //    confidence — incluye tanto las primarias como las secundarias.
  //  - Top 7 clasificados + "Otros tópicos (N)" si hay resto + "Sin clasificar"
  //    si > 0.
  const r = await client.query<RawTopicRow>(
    `WITH primaries AS (
       SELECT COALESCE(t.id::text, 'unclassified') AS topic_id_key,
              COALESCE(t.name, 'Sin clasificar') AS topic,
              ARRAY_AGG(DISTINCT s.name ORDER BY s.name) FILTER (WHERE s.name IS NOT NULL) AS subtopics,
              COUNT(*)::int AS primary_count,
              COUNT(*) FILTER (WHERE pt.sentiment = 'negativo')::int AS negative,
              COUNT(*) FILTER (WHERE pt.sentiment = 'neutral')::int AS neutral,
              COUNT(*) FILTER (WHERE pt.sentiment = 'positivo')::int AS positive
         FROM (
           SELECT m.id AS mention_id,
                  COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
                  (SELECT topic_id FROM mention_topics
                    WHERE mention_id = m.id
                    ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1) AS topic_id,
                  (SELECT subtopic_id FROM mention_topics
                    WHERE mention_id = m.id
                    ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1) AS subtopic_id
             FROM mentions m
            WHERE m.agency_id = $1
              ${universeFilterSql(opts, 'm.')}
              AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
              AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
         ) pt
         LEFT JOIN topics t ON t.id = pt.topic_id
         LEFT JOIN subtopics s ON s.id = pt.subtopic_id
         GROUP BY t.id, t.name
     ),
     multi AS (
       SELECT mt.topic_id::text AS topic_id_key,
              COUNT(DISTINCT mt.mention_id)::int AS multi_count
         FROM mention_topics mt
         JOIN mentions m ON m.id = mt.mention_id
        WHERE m.agency_id = $1
          ${universeFilterSql(opts, 'm.')}
          AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
          AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
        GROUP BY mt.topic_id
     )
     SELECT COALESCE(p.topic_id_key, mu.topic_id_key) AS topic_id_key,
            COALESCE(p.topic, t2.name) AS topic,
            p.subtopics,
            COALESCE(p.primary_count, 0)::int AS primary_count,
            GREATEST(COALESCE(mu.multi_count, 0) - COALESCE(p.primary_count, 0), 0)::int AS secondary_count,
            COALESCE(p.negative, 0)::int AS negative,
            COALESCE(p.neutral, 0)::int AS neutral,
            COALESCE(p.positive, 0)::int AS positive
       -- MET-04: FULL JOIN para listar también los tópicos que solo aparecen
       -- como secundarios (primary_count = 0).
       FROM primaries p
       FULL JOIN multi mu ON mu.topic_id_key = p.topic_id_key
       LEFT JOIN topics t2 ON t2.id::text = mu.topic_id_key
      ORDER BY 4 DESC, 5 DESC, 1 ASC`,
    [agencyId, startYmd, endYmd],
  );

  const keyByTopic = new Map(r.rows.map((row) => [row.topic, String(row.topic_id_key)]));
  const allRows: TopicTableRow[] = r.rows.map((row): TopicTableRow => ({
    topic: row.topic,
    subtopics: ((row.subtopics ?? []) as string[]).slice(0, 3).join(' · '),
    total: Number(row.primary_count),
    secondaryCount: Number(row.secondary_count),
    negative: Number(row.negative),
    neutral: Number(row.neutral),
    positive: Number(row.positive),
    isUnclassified: row.topic === 'Sin clasificar',
  }));

  const classified = allRows.filter((row) => !row.isUnclassified);
  const unclassified = allRows.find((row) => row.isUnclassified);

  const top = classified.slice(0, TOP_N_TOPICS);
  const rest = classified.slice(TOP_N_TOPICS);

  const result: TopicTableRow[] = [...top];
  // MET-04: «aparece en» de «Otros tópicos» son menciones DISTINTAS que tocan
  // alguno de los tópicos plegados; sumar el de cada tópico contaba dos veces
  // la mención que toca dos de ellos.
  let restSecondary = 0;
  if (rest.length > 0) {
    const restIds = rest.map((row) => Number(keyByTopic.get(row.topic))).filter((n) => Number.isInteger(n));
    const d = await client.query<{ n: number | string }>(
      `SELECT COUNT(DISTINCT m.id)::int AS n
         FROM mentions m
         JOIN mention_topics mt ON mt.mention_id = m.id
        WHERE m.agency_id = $1
          ${universeFilterSql(opts, 'm.')}
          AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
          AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
          AND mt.topic_id = ANY($4::int[])`,
      [agencyId, startYmd, endYmd, restIds],
    );
    const restPrimary = rest.reduce((s, row) => s + row.total, 0);
    restSecondary = Math.max(0, Number(d.rows[0]?.n ?? 0) - restPrimary);
  }
  if (rest.length > 0) {
    result.push({
      topic: `Otros tópicos (${rest.length})`,
      subtopics: '',
      total: rest.reduce((s, r) => s + r.total, 0),
      secondaryCount: restSecondary,
      negative: rest.reduce((s, r) => s + r.negative, 0),
      neutral: rest.reduce((s, r) => s + r.neutral, 0),
      positive: rest.reduce((s, r) => s + r.positive, 0),
      isOther: true,
    });
  }
  if (unclassified && unclassified.total > 0) {
    result.push({
      ...unclassified,
      subtopics: 'En proceso de clasificación',
      // No tiene sentido reportar secundarias en menciones sin clasificar.
      secondaryCount: 0,
    });
  }
  return result;
}

// ============================================================
// API pública
// ============================================================

/**
 * Construye el reporte de sentimiento para una agencia y ventana de fechas.
 * Misma fuente de verdad que el correo eco-weekly-report y que /api/overview.
 *
 * `startYmd`/`endYmd` son días calendario en TZ Puerto Rico (inclusive en
 * ambos extremos). `prevStartYmd`/`prevEndYmd` definen la ventana previa para
 * computar deltas.
 */
export async function buildSentimentReport(
  client: PgClientLike,
  agencyId: string,
  startYmd: string,
  endYmd: string,
  prevStartYmd: string,
  prevEndYmd: string,
  opts?: SentimentReportOptions,
): Promise<SentimentReport> {
  const [curr, prev, dailySeries, topicsTable] = await Promise.all([
    loadTotals(client, agencyId, startYmd, endYmd, opts),
    loadTotals(client, agencyId, prevStartYmd, prevEndYmd, opts),
    loadDailySeries(client, agencyId, startYmd, endYmd, opts),
    loadTopicsTable(client, agencyId, startYmd, endYmd, opts),
  ]);

  const totals: SentimentTotals = {
    ...curr,
    total: curr.negative + curr.neutral + curr.positive,
  };

  const prevTotals: SentimentTotals = {
    ...prev,
    total: prev.negative + prev.neutral + prev.positive,
  };

  const deltaVsPrev = {
    negative: deltaPct(curr.negative, prev.negative),
    neutral: deltaPct(curr.neutral, prev.neutral),
    positive: deltaPct(curr.positive, prev.positive),
  };

  return {
    periodStart: startYmd,
    periodEnd: endYmd,
    totals,
    prevTotals,
    deltaVsPrev,
    dailySeries,
    topicsTable,
  };
}
