/**
 * Helpers de agregación para la acción `period-insights`. Duplica el patrón
 * del weekly-report lambda (loadSamples, buildAggregates) — no se factoriza a
 * @eco/shared todavía porque el shape exacto de las queries es local; un PR
 * futuro puede DRY-ear si conviene.
 *
 * Las funciones aquí toman un pg.Client y devuelven exactamente lo que
 * `buildSentimentInsightsPrompt` y `buildDailySummaryPrompt` esperan.
 */
import { buildSentimentReport, loadAgencyCoverage, prevWindowBaseline, prWindowRangeSql, universeFilterSql } from '@eco/shared';
import type { PgClientLike, SentimentReport, SentimentTotals, UniverseOptions } from '@eco/shared';
import type { MentionSample, WeeklyAggregates } from '@eco/shared';
import { pickSpread, sampleSlices } from './sample-spread';

// UNIVERSO Y DÍA DE PUERTO RICO (auditoría 30 contra 90 días, 8-dic-2026).
// Las consultas de este archivo filtraban `published_at >= $2::date AND <
// $3::date + 1 day` (corte en UTC, 4 horas corrido) y solo `is_duplicate =
// false`: contaban también la pertinencia baja. El modelo leía fuentes,
// autores, municipios y emociones de otro universo que el total del mismo
// prompt: DF +297 menciones a 30 días (19.8 %) y +1,179 a 90 (16.3 %; «Online
// News» 3,046 en el prompt contra 2,317 en el tablero), DDECPR +77 % / +53 %,
// Gobernadora +36 %. Ahora todas usan `universeFilterSql` (el universo de los
// totales; `opts` vacío = el histórico) y `prWindowRangeSql` (días de PR).

/**
 * `WeeklyAggregates` + los totales REALES del periodo previo (el motor de
 * redacción los usa para la variación con base mínima; el prompt legacy no
 * lee este campo).
 */
export type PeriodAggregates = WeeklyAggregates & { prevTotals: SentimentTotals };

export function agencyShortName(slug: string): string {
  // Reglas heurísticas del weekly-report para acortar el nombre de la agencia.
  if (slug.startsWith('ddec')) return 'DDEC';
  if (slug.startsWith('dtop')) return 'DTOP';
  if (slug.startsWith('dac')) return 'DACo';
  if (slug.startsWith('aaa')) return 'AAA';
  return slug.toUpperCase().slice(0, 6);
}

export function normalizeSentiment(s: string | null | undefined): 'negative' | 'neutral' | 'positive' | null {
  if (s === 'negativo' || s === 'negative') return 'negative';
  if (s === 'positivo' || s === 'positive') return 'positive';
  if (s === 'neutral') return 'neutral';
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function buildPeriodAggregates(
  client: any,
  agency: { id: string; slug: string; name: string },
  startDate: string,
  endDate: string,
  prevStartDate: string,
  prevEndDate: string,
  /** Universo de la agencia; vacío = el histórico, el de los totales de siempre. */
  opts?: UniverseOptions,
): Promise<PeriodAggregates> {
  const sentimentReport: SentimentReport = await buildSentimentReport(
    client as PgClientLike, agency.id, startDate, endDate, prevStartDate, prevEndDate, opts,
  );

  const byTopic = sentimentReport.topicsTable
    .filter((t) => !t.isOther && !t.isUnclassified)
    .slice(0, 10)
    .map((t) => ({
      topic: t.topic,
      subtopics: t.subtopics ? t.subtopics.split(' · ') : [],
      total: t.total,
      negative: t.negative,
      neutral: t.neutral,
      positive: t.positive,
    }));

  const byMuniRows = await client.query(
    `SELECT mu.name AS municipality,
            COUNT(DISTINCT m.id)::int AS total,
            COUNT(DISTINCT m.id) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) = 'negativo')::int AS negative
       FROM mentions m
       JOIN mention_municipalities mm ON mm.mention_id = m.id
       JOIN municipalities mu ON mu.id = mm.municipality_id
      WHERE m.agency_id = $1
        ${universeFilterSql(opts, 'm.')}
        ${prWindowRangeSql('m.')}
      GROUP BY mu.id, mu.name
      ORDER BY negative DESC, total DESC
      LIMIT 10`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const byMunicipality = byMuniRows.rows.map((r: any) => ({
    municipality: r.municipality, total: r.total, negative: r.negative,
  }));

  const topAuthorsRows = await client.query(
    `SELECT author, COUNT(*)::int AS mentions,
            (SELECT COALESCE(m2.nlp_sentiment, m2.bw_sentiment)
               FROM mentions m2
              WHERE m2.agency_id = $1 AND m2.author = m.author
                ${universeFilterSql(opts, 'm2.')}
                ${prWindowRangeSql('m2.')}
              GROUP BY 1
              ORDER BY COUNT(*) DESC
              LIMIT 1) AS dominant_sentiment
       FROM mentions m
      WHERE m.agency_id = $1
        ${universeFilterSql(opts, 'm.')}
        AND m.author IS NOT NULL AND m.author <> ''
        ${prWindowRangeSql('m.')}
      GROUP BY m.author
      ORDER BY mentions DESC
      LIMIT 8`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topAuthors = topAuthorsRows.rows.map((r: any) => ({
    author: r.author,
    mentions: r.mentions,
    sentiment: (normalizeSentiment(r.dominant_sentiment) ?? 'neutral') as 'negative' | 'neutral' | 'positive',
  }));

  const topSourcesRows = await client.query(
    `SELECT COALESCE(content_source_name, domain) AS source, COUNT(*)::int AS mentions
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        ${prWindowRangeSql()}
        AND COALESCE(content_source_name, domain) IS NOT NULL
      GROUP BY source
      ORDER BY mentions DESC
      LIMIT 8`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topSources = topSourcesRows.rows.map((r: any) => ({ source: r.source, mentions: r.mentions }));

  const emotionsRows = await client.query(
    `SELECT emo::text AS emotion, COUNT(*)::int AS cnt
       FROM mentions m, jsonb_array_elements_text(COALESCE(m.nlp_emotions, '[]'::jsonb)) AS emo
      WHERE m.agency_id = $1
        ${universeFilterSql(opts, 'm.')}
        ${prWindowRangeSql('m.')}
      GROUP BY emo
      ORDER BY cnt DESC
      LIMIT 6`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topEmotions = emotionsRows.rows.map((r: any) => ({
    emotion: String(r.emotion).replace(/^"|"$/g, ''),
    count: r.cnt,
  }));

  return {
    periodStart: startDate,
    periodEnd: endDate,
    agencyName: agency.name,
    agencyShortName: agencyShortName(agency.slug),
    totals: sentimentReport.totals,
    deltaVsPrevWeek: sentimentReport.deltaVsPrev,
    dailySeries: sentimentReport.dailySeries.map((d) => ({
      date: d.date,
      negative: d.negative,
      neutral: d.neutral,
      positive: d.positive,
    })),
    byTopic,
    byMunicipality,
    topAuthors,
    topSources,
    topEmotions,
    prevTotals: sentimentReport.prevTotals,
  };
}

/** Muestras por sentimiento que lee el modelo. */
export const SAMPLES_PER_SENTIMENT = 20;

/**
 * Las menciones de más interacción de la ventana, por sentimiento. Universo
 * estricto (alta/media, sin duplicados) y días de Puerto Rico. Cuando la
 * ventana pasa de 31 días se reparten en tercios (sample-spread.ts): a 90 días
 * las 20 de DF caían todas entre el 22-sep y el 20-oct y ninguna en el último
 * mes (8-dic-2026).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadSamples(
  client: any,
  agencyId: string,
  startDate: string,
  endDate: string,
): Promise<{ negative: MentionSample[]; neutral: MentionSample[]; positive: MentionSample[] }> {
  const result: Record<string, MentionSample[]> = { negative: [], neutral: [], positive: [] };
  const map: Record<string, 'negativo' | 'neutral' | 'positivo'> = {
    negative: 'negativo', neutral: 'neutral', positive: 'positivo',
  };
  const slices = sampleSlices(startDate, endDate, SAMPLES_PER_SENTIMENT);
  for (const key of Object.keys(result) as Array<keyof typeof result>) {
    // Cada tramo pide la cuota ENTERA: si otro tramo no llena la suya, sus
    // sobrantes completan la muestra (pickSpread).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const perSlice: any[][] = [];
    for (const slice of slices) {
      const r = await client.query(
        `SELECT m.id, m.published_at, m.title, m.snippet, m.author, m.content_source_name, m.url,
                m.page_type, m.engagement_score, m.nlp_pertinence, m.nlp_emotions,
                COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
                t.name AS topic, s.name AS subtopic, mu.name AS municipality
           FROM mentions m
           LEFT JOIN LATERAL (
             SELECT topic_id, subtopic_id FROM mention_topics WHERE mention_id = m.id ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1
           ) mt ON true
           LEFT JOIN topics t ON t.id = mt.topic_id
           LEFT JOIN subtopics s ON s.id = mt.subtopic_id
           LEFT JOIN LATERAL (
             SELECT municipality_id FROM mention_municipalities WHERE mention_id = m.id LIMIT 1
           ) mm ON true
           LEFT JOIN municipalities mu ON mu.id = mm.municipality_id
          WHERE m.agency_id = $1
            ${universeFilterSql({ strictUniverse: true }, 'm.')}
            ${prWindowRangeSql('m.')}
            AND COALESCE(m.nlp_sentiment, m.bw_sentiment) = $4
          ORDER BY COALESCE(m.engagement_score, 0) DESC, m.published_at DESC
          LIMIT ${SAMPLES_PER_SENTIMENT}`,
        [agencyId, slice.startYmd, slice.endYmd, map[key]],
      );
      perSlice.push(r.rows);
    }
    const rows = pickSpread(
      perSlice, slices.map((sl) => sl.quota), SAMPLES_PER_SENTIMENT,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (row: any) => Number(row.engagement_score ?? 0),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (row: any) => new Date(row.published_at).getTime(),
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    result[key] = rows.map((row: any) => ({
      id: row.id,
      createdAt: (row.published_at as Date).toISOString(),
      text: `${row.title ? row.title + ' — ' : ''}${row.snippet ?? ''}`.trim(),
      sentiment: key as 'negative' | 'neutral' | 'positive',
      topic: row.topic,
      subtopic: row.subtopic,
      municipality: row.municipality,
      author: row.author,
      source: row.content_source_name,
      url: row.url,
      pageType: row.page_type,
      engagement: row.engagement_score != null ? Number(row.engagement_score) : null,
      pertinence: (row.nlp_pertinence as 'alta' | 'media' | 'baja' | null) ?? null,
      emotions: Array.isArray(row.nlp_emotions) ? row.nlp_emotions : [],
    }));
  }
  return result as { negative: MentionSample[]; neutral: MentionSample[]; positive: MentionSample[] };
}

/**
 * Carga datos compactos para `metric-insight`: subcomponentes del último
 * snapshot dentro del rango + top topics / authors / municipalities. Devuelve
 * lo mínimo que el prompt necesita para describir el porqué de la métrica.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadMetricInsightContext(
  client: any,
  agency: { id: string; slug: string; name: string },
  startDate: string,
  endDate: string,
  /** Universo de la agencia; vacío = el histórico. */
  opts?: UniverseOptions,
): Promise<{
  snapshot: Record<string, number | null>;
  topTopics: Array<{ topic: string; total: number; negative: number; positive: number }>;
  topAuthors: Array<{ author: string; mentions: number }>;
  topMunicipalities: Array<{ municipality: string; total: number; negative: number }>;
  totalMentions: number;
  /** Porcentaje contra el periodo anterior; null sin base (anterior en cero o fuera de la cobertura). */
  totalMentionsDelta: number | null;
}> {
  // Snapshot más reciente dentro de la ventana.
  const snapRes = await client.query(
    `SELECT *
       FROM daily_metric_snapshots
      WHERE agency_id = $1
        AND date >= $2::date
        AND date <= $3::date
      ORDER BY date DESC
      LIMIT 1`,
    [agency.id, startDate, endDate],
  );
  const snapshot = (snapRes.rows[0] ?? {}) as Record<string, unknown>;

  // Top topics primary-confidence.
  const topicRes = await client.query(
    `WITH primaries AS (
       SELECT t.name AS topic,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE pt.sentiment = 'negativo')::int AS negative,
              COUNT(*) FILTER (WHERE pt.sentiment = 'positivo')::int AS positive
         FROM (
           SELECT m.id AS mention_id,
                  COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
                  (SELECT topic_id FROM mention_topics
                     WHERE mention_id = m.id
                     ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1) AS topic_id
             FROM mentions m
            WHERE m.agency_id = $1
              ${universeFilterSql(opts, 'm.')}
              ${prWindowRangeSql('m.')}
         ) pt
         JOIN topics t ON t.id = pt.topic_id
        GROUP BY t.name
        ORDER BY total DESC
        LIMIT 5
     )
     SELECT topic, total, negative, positive FROM primaries`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topTopics = topicRes.rows.map((r: any) => ({
    topic: r.topic, total: r.total, negative: r.negative, positive: r.positive,
  }));

  const authorRes = await client.query(
    `SELECT author, COUNT(*)::int AS mentions
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        AND author IS NOT NULL AND author <> ''
        ${prWindowRangeSql()}
      GROUP BY author
      ORDER BY mentions DESC
      LIMIT 3`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topAuthors = authorRes.rows.map((r: any) => ({ author: r.author, mentions: r.mentions }));

  const muniRes = await client.query(
    `SELECT mu.name AS municipality,
            COUNT(DISTINCT m.id)::int AS total,
            COUNT(DISTINCT m.id) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) = 'negativo')::int AS negative
       FROM mentions m
       JOIN mention_municipalities mm ON mm.mention_id = m.id
       JOIN municipalities mu ON mu.id = mm.municipality_id
      WHERE m.agency_id = $1
        ${universeFilterSql(opts, 'm.')}
        ${prWindowRangeSql('m.')}
      GROUP BY mu.id, mu.name
      ORDER BY negative DESC, total DESC
      LIMIT 5`,
    [agency.id, startDate, endDate],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const topMunicipalities = muniRes.rows.map((r: any) => ({
    municipality: r.municipality, total: r.total, negative: r.negative,
  }));

  // Volume + delta vs ventana previa.
  const days = Math.round((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000) + 1;
  const totalRes = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        ${prWindowRangeSql()}`,
    [agency.id, startDate, endDate],
  );
  const totalMentions = Number(totalRes.rows[0]?.total ?? 0);
  const prevStart = new Date(new Date(startDate).getTime() - days * 86400000);
  const prevEnd = new Date(new Date(startDate).getTime() - 86400000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const prevRes = await client.query(
    `SELECT COUNT(*)::int AS total
       FROM mentions
      WHERE agency_id = $1
        ${universeFilterSql(opts)}
        ${prWindowRangeSql()}`,
    [agency.id, fmt(prevStart), fmt(prevEnd)],
  );
  const prevTotal = Number(prevRes.rows[0]?.total ?? 0);
  // Guarda de periodo anterior (@eco/shared/coverage): sin base entera no hay
  // porcentaje. DF a 90 días comparaba contra 57 de 90 días (+349 %). Un
  // anterior en cero tampoco es «+100 %».
  const prevBase = prevWindowBaseline(await loadAgencyCoverage(client as PgClientLike, agency.id), fmt(prevStart), fmt(prevEnd));
  const totalMentionsDelta = prevBase.volume && prevTotal > 0 ? ((totalMentions - prevTotal) / prevTotal) * 100 : null;

  return {
    snapshot: Object.fromEntries(
      Object.entries(snapshot).map(([k, v]) => [k, typeof v === 'number' || typeof v === 'string' ? Number(v) || null : null]),
    ),
    topTopics,
    topAuthors,
    topMunicipalities,
    totalMentions,
    totalMentionsDelta,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadTodaySamples(client: any, agencyId: string, endYmd: string): Promise<MentionSample[]> {
  const r = await client.query(
    `SELECT m.id, m.published_at, m.title, m.snippet, m.author, m.content_source_name,
            COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
            t.name AS topic, mu.name AS municipality
       FROM mentions m
       LEFT JOIN LATERAL (
         SELECT topic_id FROM mention_topics WHERE mention_id = m.id ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1
       ) mt ON true
       LEFT JOIN topics t ON t.id = mt.topic_id
       LEFT JOIN LATERAL (
         SELECT municipality_id FROM mention_municipalities WHERE mention_id = m.id LIMIT 1
       ) mm ON true
       LEFT JOIN municipalities mu ON mu.id = mm.municipality_id
      WHERE m.agency_id = $1
        AND m.is_duplicate = false
        AND m.nlp_pertinence IN ('alta','media')
        AND m.published_at >= ($2::date)
        AND m.published_at <  (($2::date) + INTERVAL '1 day')
      ORDER BY COALESCE(m.engagement_score, 0) DESC
      LIMIT 12`,
    [agencyId, endYmd],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return r.rows.map((row: any) => ({
    id: row.id,
    createdAt: (row.published_at as Date).toISOString(),
    text: `${row.title ? row.title + ' — ' : ''}${row.snippet ?? ''}`.trim(),
    sentiment: (normalizeSentiment(row.sentiment) ?? 'neutral') as 'negative' | 'neutral' | 'positive',
    topic: row.topic ?? null,
    municipality: row.municipality ?? null,
    author: row.author ?? null,
    source: row.content_source_name ?? null,
  }));
}

/**
 * Lo que se dijo UN día (TZ Puerto Rico): las menciones pertinentes de más
 * resonancia, de cualquier sentimiento. Alimenta el rótulo de los días pico
 * de la tendencia del Overview — el modelo nombra qué pasó a partir de esto.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadDaySamples(client: any, agencyId: string, ymd: string, limit = 6): Promise<MentionSample[]> {
  const r = await client.query(
    `SELECT m.id, m.published_at, m.title, m.snippet, m.author, m.content_source_name, m.url,
            m.page_type, m.engagement_score, m.nlp_pertinence,
            COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment
       FROM mentions m
      WHERE m.agency_id = $1
        AND m.is_duplicate = false
        AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date = $2::date
        AND m.nlp_pertinence IN ('alta','media')
      ORDER BY COALESCE(m.engagement_score, 0) DESC, m.published_at DESC
      LIMIT ${Math.max(1, Math.min(20, limit))}`,
    [agencyId, ymd],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return r.rows.map((row: any) => ({
    id: row.id,
    createdAt: (row.published_at as Date).toISOString(),
    text: `${row.title ? row.title + ' — ' : ''}${row.snippet ?? ''}`.trim(),
    sentiment: row.sentiment === 'negativo' || row.sentiment === 'negative' ? 'negative'
      : row.sentiment === 'positivo' || row.sentiment === 'positive' ? 'positive' : 'neutral',
    author: row.author,
    source: row.content_source_name,
    url: row.url,
    pageType: row.page_type,
    engagement: row.engagement_score != null ? Number(row.engagement_score) : null,
    pertinence: (row.nlp_pertinence as 'alta' | 'media' | 'baja' | null) ?? null,
  }));
}

/**
 * Candidatas a foto de portada del periodo: noticias, blogs y foros
 * pertinentes de la ventana (a un visitante sin sesión las redes le sirven su
 * logo como og:image).
 *
 * El orden NO puede depender del engagement: en las noticias vale ~0, así que
 * el desempate por fecha elegía siempre la nota más reciente y la foto era la
 * misma para 7, 30 y 90 días. Se ordena por lo que hace a una nota
 * representativa de la ventana —cae en un día de mucho volumen, su tópico pesa
 * en la ventana, pertinencia alta, medio grande— y se reparten: una nota por
 * tópico y día, hasta tres por día. Sin ese reparto, en 30 días (tópico
 * dominante «Desarrollo Empresarial») el día pico solo aportaba notas de
 * ayudas a comerciantes y el titular del FEI salía con una foto de billetes.
 * La elección final la hace el modelo que escribe el titular (hero_index).
 */
export interface HeroCandidate {
  url: string | null;
  title: string;
  pageType: string | null;
  resolvedImageUrl: string | null;
  sourceName: string | null;
  publishedAt: Date;
  /** YYYY-MM-DD en TZ PR. */
  day: string;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadHeroCandidates(client: any, agencyId: string, startYmd: string, endYmd: string, limit = 12): Promise<HeroCandidate[]> {
  const r = await client.query(
    `WITH win AS (
       SELECT m.id, m.url, m.title, m.snippet, m.page_type, m.resolved_image_url, m.content_source_name,
              m.published_at, m.nlp_pertinence, m.monthly_visitors, m.reach_estimate,
              (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date AS d,
              (SELECT mt.topic_id FROM mention_topics mt
                WHERE mt.mention_id = m.id
                ORDER BY mt.confidence DESC NULLS LAST, mt.topic_id ASC LIMIT 1) AS topic_id
         FROM mentions m
        WHERE m.agency_id = $1
          AND m.is_duplicate = false
          AND m.nlp_pertinence IN ('alta','media')
          AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date BETWEEN $2::date AND $3::date
     ),
     day_vol AS (SELECT d, COUNT(*) AS n FROM win GROUP BY d),
     topic_vol AS (SELECT topic_id, COUNT(*) AS n FROM win WHERE topic_id IS NOT NULL GROUP BY topic_id),
     per_topic_day AS (
       SELECT w.*, dv.n AS day_n, COALESCE(tv.n, 0) AS topic_n,
              ROW_NUMBER() OVER (
                PARTITION BY w.d, w.topic_id
                ORDER BY (w.nlp_pertinence = 'alta') DESC,
                         COALESCE(w.monthly_visitors, w.reach_estimate, 0) DESC,
                         w.published_at DESC
              ) AS rn_topic
         FROM win w
         JOIN day_vol dv ON dv.d = w.d
         LEFT JOIN topic_vol tv ON tv.topic_id = w.topic_id
        WHERE lower(w.page_type) IN ('news','blog','forum')
          AND w.url IS NOT NULL
     ),
     ranked AS (
       SELECT p.*,
              ROW_NUMBER() OVER (
                PARTITION BY p.d
                ORDER BY p.topic_n DESC, (p.nlp_pertinence = 'alta') DESC,
                         COALESCE(p.monthly_visitors, p.reach_estimate, 0) DESC
              ) AS rn_day
         FROM per_topic_day p
        WHERE p.rn_topic = 1
     )
     SELECT url, COALESCE(NULLIF(TRIM(title), ''), LEFT(snippet, 160)) AS title, page_type,
            resolved_image_url, content_source_name, published_at, to_char(d, 'YYYY-MM-DD') AS day
       FROM ranked
      WHERE rn_day <= 3
      ORDER BY day_n DESC, rn_day ASC, published_at DESC
      LIMIT ${Math.max(1, Math.min(20, limit))}`,
    [agencyId, startYmd, endYmd],
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return r.rows.map((row: any) => ({
    url: row.url ?? null,
    title: String(row.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    pageType: row.page_type ?? null,
    resolvedImageUrl: row.resolved_image_url ?? null,
    sourceName: row.content_source_name ?? null,
    publishedAt: new Date(row.published_at),
    day: row.day,
  }));
}

// ============================================================
// Motor de redacción (WP-8): tópicos con perfil ligero
// ============================================================

/**
 * Muestras de un tópico para el motor (con id y fecha, que el motor necesita
 * para anotar tipo, padre y día). Mismo universo y orden que
 * `loadTopicSamples` de index.ts (any-touch del tópico, no duplicadas,
 * engagement): hasta `perSentiment` por sentimiento.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadTopicComposerSamples(client: any, agencyId: string, topicId: number, since: Date, perSentiment = 6): Promise<{ negative: MentionSample[]; neutral: MentionSample[]; positive: MentionSample[] }> {
  const out: { negative: MentionSample[]; neutral: MentionSample[]; positive: MentionSample[] } = { negative: [], neutral: [], positive: [] };
  const pairs: Array<[keyof typeof out, string, string]> = [['negative', 'negativo', 'negative'], ['neutral', 'neutral', 'neutral'], ['positive', 'positivo', 'positive']];
  for (const [key, es, en] of pairs) {
    const r = await client.query(
      `SELECT m.id, m.published_at, m.title, m.snippet, m.author, m.content_source_name, m.url,
              m.page_type, m.engagement_score
         FROM mentions m
        WHERE m.agency_id = $1
          AND EXISTS (SELECT 1 FROM mention_topics mt WHERE mt.mention_id = m.id AND mt.topic_id = $2)
          AND m.is_duplicate = false
          AND m.published_at >= $3
          AND COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ($4, $5)
        ORDER BY COALESCE(m.engagement_score, 0) DESC, m.published_at DESC
        LIMIT $6`,
      [agencyId, topicId, since.toISOString(), es, en, Math.max(1, Math.min(20, perSentiment))],
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = r.rows as any[];
    out[key] = rows.map((row: any) => ({
      id: row.id,
      createdAt: (row.published_at as Date).toISOString(),
      text: `${row.title ? row.title + ' — ' : ''}${row.snippet ?? ''}`.trim(),
      sentiment: key,
      author: row.author,
      source: row.content_source_name,
      url: row.url,
      pageType: row.page_type,
      engagement: row.engagement_score != null ? Number(row.engagement_score) : null,
    }));
  }
  return out;
}

/** Serie diaria (día PR) de un tópico, mismo universo que `loadTopicAggregate` de index.ts. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadTopicDailySeries(client: any, agencyId: string, topicId: number, startYmd: string, endYmd: string): Promise<Array<{ date: string; negative: number; neutral: number; positive: number }>> {
  const r = await client.query(
    `SELECT to_char(m.published_at AT TIME ZONE 'America/Puerto_Rico', 'YYYY-MM-DD') AS d,
            COUNT(DISTINCT m.id) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('negativo','negative'))::int AS neg,
            COUNT(DISTINCT m.id) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('positivo','positive'))::int AS pos,
            COUNT(DISTINCT m.id)::int AS total
       FROM mention_topics mt
       JOIN mentions m ON m.id = mt.mention_id
      WHERE m.agency_id = $1 AND mt.topic_id = $2
        AND m.is_duplicate = false
        AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $3::date
        AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $4::date
      GROUP BY 1`,
    [agencyId, topicId, startYmd, endYmd],
  );
  const byDay = new Map<string, { negative: number; neutral: number; positive: number }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const row of r.rows as any[]) {
    const neg = Number(row.neg), pos = Number(row.pos), tot = Number(row.total);
    byDay.set(String(row.d), { negative: neg, positive: pos, neutral: Math.max(0, tot - neg - pos) });
  }
  const out: Array<{ date: string; negative: number; neutral: number; positive: number }> = [];
  for (let t = Date.parse(`${startYmd}T00:00:00Z`); t <= Date.parse(`${endYmd}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    out.push({ date: d, ...(byDay.get(d) ?? { negative: 0, neutral: 0, positive: 0 }) });
  }
  return out;
}
