/**
 * Pulso ciudadano (8-dic-2026): la portada del gabinete. Las SEIS categorías
 * ciudadanas, cada una con su índice de salud, su sentimiento y su riesgo de
 * crisis, y las agencias que la mueven.
 *
 * LO QUE HAY QUE SABER ANTES DE TOCARLO:
 *
 *  · MISMA FÓRMULA, OTRA POBLACIÓN. Los índices salen de `calculateMetrics`
 *    (@eco/shared), la misma función que las tejas de cada agencia; aquí la
 *    población son las menciones cuyos tópicos caen en la categoría. No hay una
 *    fórmula propia del pulso.
 *  · TODAS LAS FUENTES, no solo redes: prensa incluida, como los índices de
 *    agencia. Por eso sus conteos no coinciden con los del lente ciudadano
 *    (Tabla, Sala, Radar), que cuenta publicaciones en redes.
 *  · LA HISTORIA SE CALCULA DE LAS MENCIONES. `daily_metric_snapshots` es por
 *    agencia; la de una categoría no existe guardada, así que se arma por día
 *    con los hasta HISTORY_DAYS días anteriores a la ventana, y solo desde que
 *    TODAS las agencias que la alimentan tienen cobertura continua (si no, la
 *    entrada de una agencia parecería un pico de la categoría).
 *  · UNA MENCIÓN CUENTA UNA VEZ POR CATEGORÍA Y AGENCIA. Con dos tópicos de la
 *    misma categoría cuenta una vez; con tópicos de dos categorías, en las dos
 *    (las seis no suman el total). La que está en dos agencias cuenta en cada
 *    una, igual que en las tejas por agencia: es un 5 % de las publicaciones.
 *  · LAS SEIS SALEN SIEMPRE, en el orden de `CITIZEN_CATEGORIES`. La que no
 *    tiene agencias conectadas se dice, no se esconde.
 */
import {
  AGENCY_SHORT_LABEL, HISTORY_DAYS, MIN_WINDOW_MENTIONS, addDaysYmd, calculateMetrics, crisisBand,
  formatMetric, universeFilterSql,
  type DailyAggregates, type HistoricalSnapshot, type MetricDisplay, type PgClientLike, type UniverseOptions,
} from '@eco/shared';
import { CITIZEN_CATEGORIES, TOPIC_CATEGORY, type CitizenKind } from './citizen-categories';

const TZ = 'America/Puerto_Rico';

export interface PulseDayRow {
  agencySlug: string;
  category: string;
  day: string;
  agg: DailyAggregates;
}

export interface PulseCategory {
  key: string;
  name: string;
  kind: CitizenKind;
  question: string;
  covers: string;
  /** Menciones de la ventana (todas las fuentes). */
  total: number;
  positive: number;
  neutral: number;
  negative: number;
  reach: number;
  bhi: number | null;
  nss: number | null;
  crisis: number | null;
  crisisBand: string | null;
  /** Menos de MIN_WINDOW_MENTIONS: hay menciones pero no se publican índices. */
  lowSample: boolean;
  display: { bhi: MetricDisplay; nss: MetricDisplay; crisis: MetricDisplay };
  /** Agencias con menciones en la categoría, de más a menos. */
  agencies: { slug: string; label: string; n: number }[];
}

export interface CitizenPulse {
  categories: PulseCategory[];
}

const ZERO: DailyAggregates = {
  totalMentions: 0, positiveCount: 0, neutralCount: 0, negativeCount: 0, highPertinenceCount: 0,
  relevantMentionsCount: 0, relevantNegativeCount: 0, totalLikes: 0, totalComments: 0, totalShares: 0,
  totalReach: 0, totalImpact: 0, totalEngagementScore: 0,
};

function add(a: DailyAggregates, b: DailyAggregates): DailyAggregates {
  const out = { ...a };
  for (const k of Object.keys(ZERO) as (keyof DailyAggregates)[]) out[k] = a[k] + b[k];
  return out;
}

/**
 * Arma el pulso. `rows` trae la ventana y los días anteriores (historia);
 * `historyFrom` dice, por categoría, desde qué día vale la historia (null = sin
 * cota). Función pura.
 */
export function buildCitizenPulse(input: {
  rows: PulseDayRow[];
  startYmd: string;
  endYmd: string;
  historyFrom?: Record<string, string | null>;
}): CitizenPulse {
  const { startYmd, endYmd } = input;
  const windowDays = Math.max(1, Math.round((Date.parse(`${endYmd}T00:00:00Z`) - Date.parse(`${startYmd}T00:00:00Z`)) / 86400000) + 1);

  const categories = CITIZEN_CATEGORIES.map((meta): PulseCategory => {
    const mine = input.rows.filter((r) => r.category === meta.key);
    const byDay = new Map<string, DailyAggregates>();
    const byAgency = new Map<string, number>();
    let win = ZERO;
    for (const r of mine) {
      if (r.day > endYmd) continue;
      if (r.day >= startYmd) {
        win = add(win, r.agg);
        byAgency.set(r.agencySlug, (byAgency.get(r.agencySlug) ?? 0) + r.agg.totalMentions);
      } else {
        byDay.set(r.day, add(byDay.get(r.day) ?? ZERO, r.agg));
      }
    }

    // Historia: un «snapshot» por día anterior, del más reciente al más viejo,
    // con los días sin menciones en cero (como daily_metric_snapshots).
    const history: HistoricalSnapshot[] = [];
    const floor = input.historyFrom?.[meta.key] ?? null;
    const first = mine.reduce<string | null>((m, r) => (m == null || r.day < m ? r.day : m), null);
    for (let i = 1; i <= HISTORY_DAYS; i++) {
      const day = addDaysYmd(startYmd, -i);
      if ((floor && day < floor) || !first || day < first) break;
      const agg = byDay.get(day) ?? ZERO;
      const m = calculateMetrics(agg, [], 1);
      history.push({
        date: day, totalMentions: agg.totalMentions, negativeCount: agg.negativeCount, nss: m.nss,
        totalReach: agg.totalReach, totalEngagementScore: agg.totalEngagementScore, engagementRate: m.engagementRate,
      });
    }

    const lowSample = win.totalMentions > 0 && win.totalMentions < MIN_WINDOW_MENTIONS;
    const m = calculateMetrics(lowSample ? { ...win, totalMentions: 0 } : win, history, windowDays);
    return {
      key: meta.key, name: meta.name, kind: meta.kind, question: meta.question, covers: meta.covers,
      total: win.totalMentions, positive: win.positiveCount, neutral: win.neutralCount, negative: win.negativeCount,
      reach: win.totalReach,
      bhi: m.brandHealthIndex, nss: m.nss, crisis: m.crisisRiskScore,
      crisisBand: m.crisisRiskScore != null ? crisisBand(m.crisisRiskScore) : null,
      lowSample,
      display: {
        bhi: formatMetric('bhi', m.brandHealthIndex),
        nss: formatMetric('nss', m.nss),
        crisis: formatMetric('crisis', m.crisisRiskScore),
      },
      agencies: [...byAgency.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
        .map(([slug, n]) => ({ slug, label: AGENCY_SHORT_LABEL[slug] ?? slug.toUpperCase(), n })),
    };
  });
  return { categories };
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

// Una fila por (categoría, día) de UNA agencia. El mapa tópico→categoría entra
// como dos arreglos paralelos; DISTINCT evita contar dos veces la mención con
// dos tópicos de la misma categoría. Mismas columnas que loadAggregatesForWindow.
const pulseSql = (opts?: UniverseOptions) => `/* lente-ciudadano · pulso */
WITH map AS (SELECT * FROM unnest($4::text[], $5::text[]) AS x(slug, cat)),
mc AS (
  SELECT DISTINCT m.id, map.cat
    FROM mentions m
    JOIN mention_topics mt ON mt.mention_id = m.id
    JOIN topics t ON t.id = mt.topic_id
    JOIN map ON map.slug = t.slug
   WHERE m.agency_id = $1
     ${universeFilterSql(opts, 'm.')}
     AND (m.published_at AT TIME ZONE '${TZ}')::date >= $2::date
     AND (m.published_at AT TIME ZONE '${TZ}')::date <= $3::date
)
SELECT mc.cat,
       to_char((m.published_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day,
       COUNT(*)::int AS total_mentions,
       COUNT(*) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('positivo','positive'))::int AS positive_count,
       COUNT(*) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('neutral'))::int AS neutral_count,
       COUNT(*) FILTER (WHERE COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('negativo','negative'))::int AS negative_count,
       COUNT(*) FILTER (WHERE m.nlp_pertinence = 'alta')::int AS high_pertinence_count,
       COUNT(*) FILTER (WHERE m.nlp_pertinence IN ('alta','media'))::int AS relevant_mentions_count,
       COUNT(*) FILTER (WHERE m.nlp_pertinence IN ('alta','media') AND COALESCE(m.nlp_sentiment, m.bw_sentiment) IN ('negativo','negative'))::int AS relevant_negative_count,
       COALESCE(SUM(m.likes), 0)::int AS total_likes,
       COALESCE(SUM(m.comments), 0)::int AS total_comments,
       COALESCE(SUM(m.shares), 0)::int AS total_shares,
       COALESCE(SUM(m.reach_estimate), 0)::bigint AS total_reach,
       COALESCE(SUM(m.impact), 0)::float AS total_impact,
       COALESCE(SUM(m.engagement_score), 0)::float AS total_engagement_score
  FROM mc JOIN mentions m ON m.id = mc.id
 GROUP BY 1, 2`;

interface DbRow {
  cat: string; day: string;
  total_mentions: number | string; positive_count: number | string; neutral_count: number | string;
  negative_count: number | string; high_pertinence_count: number | string; relevant_mentions_count: number | string;
  relevant_negative_count: number | string; total_likes: number | string; total_comments: number | string;
  total_shares: number | string; total_reach: number | string; total_impact: number | string;
  total_engagement_score: number | string;
}

export interface PulseAgency { id: string; slug: string }

/**
 * Trae las filas (ventana + historia) de cada agencia. La cobertura NO se pide
 * aquí: la ruta ya la carga para las tejas por agencia y la pasa a
 * `pulseHistoryFrom`, así el pulso no añade esa consulta.
 */
export async function loadPulseRows(
  pool: PgClientLike,
  agencies: PulseAgency[],
  window: { startYmd: string; endYmd: string },
  optsFor: (slug: string) => UniverseOptions,
): Promise<PulseDayRow[]> {
  const rows: PulseDayRow[] = [];
  const from = addDaysYmd(window.startYmd, -HISTORY_DAYS);
  await Promise.all(agencies.map(async (a) => {
    const map = TOPIC_CATEGORY[a.slug];
    if (!map) return;
    const slugs = Object.keys(map);
    const res = await pool.query<DbRow>(pulseSql(optsFor(a.slug)), [a.id, from, window.endYmd, slugs, slugs.map((s) => map[s])]);
    for (const r of res.rows) {
      rows.push({
        agencySlug: a.slug, category: r.cat, day: r.day,
        agg: {
          totalMentions: Number(r.total_mentions), positiveCount: Number(r.positive_count),
          neutralCount: Number(r.neutral_count), negativeCount: Number(r.negative_count),
          highPertinenceCount: Number(r.high_pertinence_count), relevantMentionsCount: Number(r.relevant_mentions_count),
          relevantNegativeCount: Number(r.relevant_negative_count), totalLikes: Number(r.total_likes),
          totalComments: Number(r.total_comments), totalShares: Number(r.total_shares), totalReach: Number(r.total_reach),
          totalImpact: Number(r.total_impact), totalEngagementScore: Number(r.total_engagement_score),
        },
      });
    }
  }));
  return rows;
}

/**
 * Desde qué día vale la historia de cada categoría: el inicio de cobertura MÁS
 * RECIENTE entre las agencias que la alimentan.
 */
export function pulseHistoryFrom(coverageStartBySlug: Record<string, string | null>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [slug, start] of Object.entries(coverageStartBySlug)) {
    const map = TOPIC_CATEGORY[slug];
    if (!map || !start) continue;
    for (const cat of new Set(Object.values(map))) {
      if (!out[cat] || start > out[cat]!) out[cat] = start;
    }
  }
  return out;
}
