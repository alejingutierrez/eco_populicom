/**
 * MET-04 · Conteo ÚNICO de menciones por tópico.
 *
 * Una mención puede tocar varios tópicos (`mention_topics`). El producto usa
 * dos cifras, siempre con estos nombres:
 *
 *   - `primary`   «Menciones del tema»: el tópico es el PRINCIPAL de la mención
 *                 (la fila de mayor confianza; empate → `topic_id` menor).
 *                 Los `primary` de todos los tópicos suman el total clasificado
 *                 y son la base de todo porcentaje.
 *   - `appearsIn` «Aparece en»: el tópico es principal O secundario. No suma el
 *                 total y nunca lleva porcentaje.
 *
 * Todo conteo por tópico de correos, resúmenes y alertas sale de aquí, con el
 * mismo filtro de universo que el panel (`universeFilterSql`). La tabla del
 * reporte compartido (`loadTopicsTable`) y la de `/api/eco-data` conservan su
 * SQL propio; `scripts/contract-check-live.ts` (G7) vigila que den lo mismo.
 */
import { universeFilterSql, type UniverseOptions } from '../universe';
import type { PgClientLike } from './sentiment-report';

/** Orden canónico del tópico principal de una mención. No lo cambies sin cambiar todos sus usos. */
export const PRIMARY_TOPIC_ORDER_SQL = 'ORDER BY confidence DESC NULLS LAST, topic_id ASC';

/** Ventana por días calendario de Puerto Rico (inclusive) o por instantes. */
export type TopicCountWindow =
  | { startYmd: string; endYmd: string }
  | { since: Date | string; until?: Date | string | null };

export interface TopicCount {
  topicId: number;
  slug: string;
  topic: string;
  /** Menciones cuyo tópico principal es este. */
  primary: number;
  /** Menciones donde aparece, como principal o secundario. Siempre >= primary. */
  appearsIn: number;
  /** Sentimiento de las menciones donde es principal. */
  negative: number;
  neutral: number;
  positive: number;
}

const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : d);

/** SQL y parámetros del conteo. Exportado para las pruebas. */
export function topicCountsQuery(agencyId: string, window: TopicCountWindow, opts?: UniverseOptions): { text: string; values: unknown[] } {
  const values: unknown[] = [agencyId];
  let when: string;
  if ('startYmd' in window) {
    values.push(window.startYmd, window.endYmd);
    when = `AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
            AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date`;
  } else {
    values.push(iso(window.since));
    when = 'AND m.published_at >= $2';
    if (window.until) { values.push(iso(window.until)); when += ' AND m.published_at <= $3'; }
  }
  const text = `
    WITH universe AS (
      SELECT m.id,
             COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
             (SELECT topic_id FROM mention_topics
               WHERE mention_id = m.id
               ${PRIMARY_TOPIC_ORDER_SQL} LIMIT 1) AS primary_topic_id
        FROM mentions m
       WHERE m.agency_id = $1
         ${universeFilterSql(opts, 'm.')}
         ${when}
    ),
    appears AS (
      SELECT mt.topic_id, COUNT(DISTINCT u.id)::int AS appears_in
        FROM universe u
        JOIN mention_topics mt ON mt.mention_id = u.id
       GROUP BY mt.topic_id
    ),
    primaries AS (
      SELECT u.primary_topic_id AS topic_id,
             COUNT(*)::int AS primary_count,
             COUNT(*) FILTER (WHERE u.sentiment = 'negativo')::int AS negative,
             COUNT(*) FILTER (WHERE u.sentiment = 'neutral')::int AS neutral,
             COUNT(*) FILTER (WHERE u.sentiment = 'positivo')::int AS positive
        FROM universe u
       WHERE u.primary_topic_id IS NOT NULL
       GROUP BY u.primary_topic_id
    )
    SELECT t.id AS topic_id, t.slug, t.name AS topic,
           COALESCE(p.primary_count, 0)::int AS primary_count,
           a.appears_in,
           COALESCE(p.negative, 0)::int AS negative,
           COALESCE(p.neutral, 0)::int AS neutral,
           COALESCE(p.positive, 0)::int AS positive
      FROM appears a
      JOIN topics t ON t.id = a.topic_id
      LEFT JOIN primaries p ON p.topic_id = a.topic_id
     ORDER BY primary_count DESC, a.appears_in DESC, t.id ASC`;
  return { text, values };
}

/**
 * Conteos por tópico de una agencia en una ventana. Incluye los tópicos que
 * solo aparecen como secundarios (`primary = 0`). Orden: principal, luego
 * «aparece en», luego id.
 */
export async function loadTopicCounts(
  client: PgClientLike,
  agencyId: string,
  window: TopicCountWindow,
  opts?: UniverseOptions,
): Promise<TopicCount[]> {
  const q = topicCountsQuery(agencyId, window, opts);
  const r = await client.query<Record<string, unknown>>(q.text, q.values);
  return r.rows.map((row) => ({
    topicId: Number(row.topic_id),
    slug: String(row.slug ?? ''),
    topic: String(row.topic ?? ''),
    primary: Number(row.primary_count ?? 0),
    appearsIn: Number(row.appears_in ?? 0),
    negative: Number(row.negative ?? 0),
    neutral: Number(row.neutral ?? 0),
    positive: Number(row.positive ?? 0),
  }));
}
