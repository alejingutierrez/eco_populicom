/**
 * GET /api/ai/metric-insight
 *
 * Devuelve la serie temporal de una métrica para la ventana del period
 * solicitada + una interpretación AI generada con Claude (Bedrock).
 *
 * Query params:
 *   metric=nss|crisis|volume|bhi|polarization  (requerido)
 *   period=1D|5D|7D|1M|3M|6M|1A                (default 7D)
 *   agency=<slug>                              (resuelve via resolveAgencyId)
 *
 * Respuesta:
 *   {
 *     metric, label, value, band, deltaVsPrev,
 *     series: [{ date, fullDate, value }],
 *     interpretation: "<html con <strong> permitido>"
 *   }
 *
 * Las invocaciones se cachean en memoria (LRU TTL 30min) por
 * `(agency, metric, period)` para evitar burnear tokens si el usuario abre
 * varias veces el mismo modal.
 *
 * Motor de redacción (WP-8): con la agencia en `COMPOSER_WEB_AGENCIES` la
 * interpretación sale del perfil ligero (ver ./composer.ts): el número lo
 * pone el marcador y la banda la calcula el código como hoy. La clave del
 * caché lleva la versión del motor. Con la bandera vacía la ruta no hace
 * ninguna consulta extra y responde lo mismo que antes.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPool, dailyMetricSnapshots } from '@eco/database';
import { sql, and, eq, gte, lte, desc } from 'drizzle-orm';
import {
  resolveWindow,
  loadMetricsForWindow,
  loadSentimentTotals,
  loadDailySentimentSeries,
  METRIC_INSIGHT_SYSTEM_PROMPT,
  buildMetricInsightPrompt,
  formatMetric,
  formatDelta,
  toBhi10,
  metricBand,
  type MetricKey,
  type MetricBand,
  type MetricInsightInput,
  type PgClientLike,
  type BandedMetricKey,
  type MetricDisplay,
  type DeltaDisplay,
} from '@eco/shared';
import { resolveAgencyId } from '@/lib/agency';
import { log } from '@/lib/log';
import { consume, clientKey } from '@/lib/rate-limit';
import { composerWebActive, expectedComposerVersion } from '@/lib/ai-cache-freshness';

export const dynamic = 'force-dynamic';

const TZ = 'America/Puerto_Rico';

// In-memory LRU cache (TTL 30 min). Reset al reiniciar el contenedor — basta
// para evitar regeneraciones cuando el usuario abre el mismo modal varias
// veces dentro de la sesión.
interface CacheEntry { value: unknown; expiresAt: number }
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 50;
const cache = new Map<string, CacheEntry>();

function cacheGet(key: string): unknown | null {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() > e.expiresAt) { cache.delete(key); return null; }
  // LRU touch
  cache.delete(key); cache.set(key, e);
  return e.value;
}
function cacheSet(key: string, value: unknown): void {
  if (cache.size >= CACHE_MAX) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

const METRIC_LABELS: Record<MetricKey, string> = {
  nss: 'Net Sentiment Score',
  crisis: 'Riesgo de crisis',
  volume: 'Volumen de menciones',
  bhi: 'Brand Health Index',
  polarization: 'Polarización',
};

/**
 * Banda canónica de la métrica. Delega en `metricBand` de @eco/shared (single
 * source de umbrales + escalas, reconciliado con la UI) para que este endpoint
 * nunca diverja del vocabulario de las tarjetas. Volume no tiene banda
 * intrínseca — devuelve PROMEDIO y la API contextualiza con P25/P75 al modelo.
 * `value` es el valor CRUDO (crisis/bhi 0–1, polarization 0–100, nss −100..100).
 */
function bandFor(metric: MetricKey, value: number): MetricBand {
  if (metric === 'volume') return 'PROMEDIO';
  return metricBand(metric as BandedMetricKey, value) as MetricBand;
}

/** Extrae el valor de una métrica del bundle que devuelve loadMetricsForWindow. */
function metricValueFrom(metric: MetricKey, win: Awaited<ReturnType<typeof loadMetricsForWindow>>): number | null {
  switch (metric) {
    case 'nss': return win.nss;
    case 'crisis': return win.crisisRiskScore;
    case 'volume': return win.totals.total;
    case 'bhi': return win.brandHealthIndex;
    case 'polarization': return win.polarizationIndex;
  }
}

/** Mapea la métrica a la columna del snapshot diario para la serie temporal. */
function snapshotColumn(metric: MetricKey): keyof typeof dailyMetricSnapshots {
  switch (metric) {
    case 'nss': return 'nss';
    case 'crisis': return 'crisisRiskScore';
    case 'volume': return 'totalMentions';
    case 'bhi': return 'brandHealthIndex';
    case 'polarization': return 'polarizationIndex';
  }
}

const TZ_FMT = new Intl.DateTimeFormat('es-PR', { month: 'short', day: 'numeric', timeZone: TZ });
function esShortDate(ymd: string): string {
  // Anclamos a mediodía UTC para que la fecha en TZ AST no salte al día anterior.
  const d = new Date(`${ymd}T12:00:00Z`);
  return TZ_FMT.format(d);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rl = consume('metric-insight:' + clientKey(request), { limit: 20, windowMs: 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { error: 'Rate limit exceeded' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfter / 1000)) } },
    );
  }

  const t0 = Date.now();
  const { searchParams } = new URL(request.url);
  const metric = (searchParams.get('metric') ?? '') as MetricKey;
  const periodKey = searchParams.get('period') ?? '7D';

  if (!metric || !METRIC_LABELS[metric]) {
    return NextResponse.json({ error: `Unsupported metric: ${metric}` }, { status: 400 });
  }
  // resolveWindow: mismo contrato que el resto del producto — from/to
  // (rango del calendario) gana sobre period; presets → ventana cerrada.
  // Antes este endpoint NO soportaba from/to y los KPI del Scorecard
  // mostraban "HTTP 400" en rango personalizado (auditoría 2026-08, P0-7).
  const window = resolveWindow({
    period: periodKey,
    from: searchParams.get('from'),
    to: searchParams.get('to'),
    timeZone: TZ,
  });
  if (!window) {
    return NextResponse.json({ error: `Unsupported period: ${periodKey}` }, { status: 400 });
  }

  const agencyId = await resolveAgencyId(searchParams);
  if (!agencyId) {
    return NextResponse.json({ error: 'No agency resolved' }, { status: 404 });
  }

  // La ventana resuelta forma parte de la clave: a medianoche AST el mismo
  // periodKey pasa a describir otra ventana, y la clave vieja servía el
  // insight de ayer hasta 30 min (auditoría 2026-08).
  const { startYmd, endYmd, prevStartYmd, prevEndYmd } = window;
  // Motor: solo se resuelve la agencia si la bandera tiene algún slug.
  let composerAgency: { slug: string; name: string } | null = null;
  if (composerWebActive()) {
    const a = await (getPool() as unknown as PgClientLike).query<{ slug: string; name: string }>(
      `SELECT slug, name FROM agencies WHERE id = $1 LIMIT 1`, [agencyId],
    ).catch(() => ({ rows: [] as Array<{ slug: string; name: string }> }));
    const row = a.rows[0];
    if (row && expectedComposerVersion(row.slug, { startYmd, endYmd })) composerAgency = row;
  }
  const composerVersion = composerAgency ? expectedComposerVersion(composerAgency.slug, { startYmd, endYmd }) : null;
  const cacheKey = `${agencyId}::${metric}::${periodKey}::${startYmd}::${endYmd}${composerVersion ? `::${composerVersion}` : ''}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return NextResponse.json(cached);
  }

  try {
    const pool = getPool() as unknown as PgClientLike;

    // Métricas actuales y previas en la misma ventana — para deltaVsPrev.
    // Los CONTEOS (volume) salen del universo pertinente (misma query que
    // Overview/eco-data/correo); desde V5 (oct-2026) las métricas compuestas
    // se calculan sobre ese mismo universo.
    const [winCur, winPrev, volCur, volPrev] = await Promise.all([
      loadMetricsForWindow(pool, agencyId, startYmd, endYmd),
      loadMetricsForWindow(pool, agencyId, prevStartYmd, prevEndYmd),
      loadSentimentTotals(pool, agencyId, startYmd, endYmd),
      loadSentimentTotals(pool, agencyId, prevStartYmd, prevEndYmd),
    ]);

    const value = metric === 'volume' ? volCur.total : metricValueFrom(metric, winCur);
    const prevValue = metric === 'volume' ? volPrev.total : metricValueFrom(metric, winPrev);
    const deltaVsPrev = value != null && prevValue != null
      ? Math.round((value - prevValue) * 100) / 100
      : null;
    const band = bandFor(metric, value ?? 0);

    // Serie temporal de la métrica desde daily_metric_snapshots para la ventana actual.
    const db = getDb();
    const col = snapshotColumn(metric);
    const snaps = await db
      .select()
      .from(dailyMetricSnapshots)
      .where(and(
        eq(dailyMetricSnapshots.agencyId, agencyId),
        gte(dailyMetricSnapshots.date, startYmd),
        lte(dailyMetricSnapshots.date, endYmd),
      ))
      .orderBy(dailyMetricSnapshots.date);

    const series = snaps.map((s) => {
      const dateStr = typeof s.date === 'string' ? s.date : (s.date as Date).toISOString().slice(0, 10);
      const raw = (s as Record<string, unknown>)[col as string];
      return {
        date: esShortDate(dateStr),
        fullDate: dateStr,
        value: raw == null ? null : Number(raw),
      };
    });

    // P25/P75 histórico (90d previos al fin de ventana). Envuelto en try/catch
    // propio: una falla SQL aquí (permisos, tabla, tipo) NO debe tumbar todo el
    // endpoint (antes hacía que crisis fallara de forma única). Degradamos a
    // null y el prompt/UI siguen funcionando sin contexto histórico.
    let p25: number | null = null;
    let p75: number | null = null;
    try {
      const p25p75 = await pool.query<{ p25: number | string | null; p75: number | string | null }>(
        `SELECT
           percentile_cont(0.25) WITHIN GROUP (ORDER BY ${col === 'crisisRiskScore' ? 'crisis_risk_score'
                                                  : col === 'brandHealthIndex' ? 'brand_health_index'
                                                  : col === 'polarizationIndex' ? 'polarization_index'
                                                  : col === 'totalMentions' ? 'total_mentions'
                                                  : 'nss'}) AS p25,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY ${col === 'crisisRiskScore' ? 'crisis_risk_score'
                                                  : col === 'brandHealthIndex' ? 'brand_health_index'
                                                  : col === 'polarizationIndex' ? 'polarization_index'
                                                  : col === 'totalMentions' ? 'total_mentions'
                                                  : 'nss'}) AS p75
           FROM daily_metric_snapshots
          WHERE agency_id = $1
            AND date BETWEEN ($2::date - INTERVAL '90 days') AND $2::date`,
        [agencyId, endYmd],
      );
      p25 = p25p75.rows[0]?.p25 != null ? Number(p25p75.rows[0].p25) : null;
      p75 = p25p75.rows[0]?.p75 != null ? Number(p25p75.rows[0].p75) : null;
    } catch (err) {
      log.warn('metric-insight', 'P25/P75 query failed, degrading to null', { metric, msg: (err as Error).message });
    }

    // Top tópicos que más contribuyen a la métrica (top 3).
    // Volumen → más menciones; crisis → mayor share negativo; otros → más
    // menciones positivas o negativas según el caso. Try/catch propio: el
    // orderBy de crisis (share negativo) es el más complejo — si falla, el
    // resto del endpoint (serie, valor, banda) sigue sirviéndose sin tópicos.
    // Atribución PRIMARIA (top-confidence) + universo pertinente + GROUP BY
    // id — la misma base que TOPICS.count del dashboard. Antes era any-touch
    // dividido entre el total de todas las menciones: los shares podían
    // exceder 100% y dos tópicos homónimos se fusionaban (auditoría 2026-08).
    const totalForShare = volCur.total || 1;
    let topContributingTopics: Array<{ name: string; share: number }> = [];
    try {
      const orderBy = metric === 'crisis'
        ? `(COUNT(*) FILTER (WHERE COALESCE(pm.nlp_sentiment, pm.bw_sentiment) IN ('negativo','negative')))::float / NULLIF(COUNT(*), 0) DESC`
        : `COUNT(*) DESC`;
      const topicsRes = await pool.query<{ name: string; total: number | string }>(
        `SELECT t.name AS name, COUNT(*)::int AS total
           FROM (
             SELECT m.id, m.nlp_sentiment, m.bw_sentiment,
                    (SELECT topic_id FROM mention_topics
                       WHERE mention_id = m.id
                       ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1) AS topic_id
               FROM mentions m
              WHERE m.agency_id = $1
                AND m.is_duplicate = false
                AND (m.nlp_pertinence IS NULL OR m.nlp_pertinence <> 'baja')
                AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
                AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
           ) pm
           JOIN topics t ON t.id = pm.topic_id
          GROUP BY t.id, t.name
          HAVING COUNT(*) >= 3
          ORDER BY ${orderBy}
          LIMIT 3`,
        [agencyId, startYmd, endYmd],
      );
      topContributingTopics = topicsRes.rows.map((r) => ({
        name: r.name,
        share: Number(r.total) / totalForShare,
      }));
    } catch (err) {
      log.warn('metric-insight', 'top topics query failed, degrading to []', { metric, msg: (err as Error).message });
    }

    // BHI: el cálculo interno es 0-1 (backtest), pero la UI presenta 1-10
    // (1 = crítico, 10 = fuerte). Transformamos value, delta, P25/P75 y la
    // serie temporal antes de pasar al prompt y al cliente para que el insight
    // AI hable en la misma escala que ve el usuario en el KpiCard. Las bandas
    // (CRÍTICO/DÉBIL/SANO/FUERTE) se calculan del valor crudo y por lo tanto
    // no cambian; solo los números mostrados se reescalan.
    const toBhi = (v: number | null): number | null => v == null ? null : Number(toBhi10(v).toFixed(1));
    const displayValue = metric === 'bhi' ? toBhi(value) : value;
    const displayDelta = metric === 'bhi' && deltaVsPrev != null
      ? Number((deltaVsPrev * 9).toFixed(1))
      : deltaVsPrev;
    const displayP25 = metric === 'bhi' ? toBhi(p25) : p25;
    const displayP75 = metric === 'bhi' ? toBhi(p75) : p75;
    const displaySeries = metric === 'bhi'
      ? series.map((s) => ({ ...s, value: toBhi(s.value) }))
      : series;

    // Invocar Claude para la interpretación. Si falla, devolvemos una
    // interpretación rule-based (no rompemos la UI).
    const insightInput: MetricInsightInput = {
      metric,
      metricLabel: METRIC_LABELS[metric],
      currentValue: displayValue ?? 0,
      band,
      windowDays: window.days,
      deltaVsPrev: displayDelta,
      historicalP25: displayP25,
      historicalP75: displayP75,
      topContributingTopics,
      topMunicipality: null,
    };

    let interpretation: string;
    if (composerAgency) {
      interpretation = await composeInterpretation({
        agencyId, agency: composerAgency, metric, startYmd, endYmd, prevStartYmd, prevEndYmd,
        raw: value, prevRaw: prevValue, band, p25, p75, topics: topContributingTopics,
        totals: volCur, prevTotals: volPrev, pool,
      }).catch((err) => {
        log.warn('metric-insight', 'composer failed, using rule-based', { msg: (err as Error).message });
        return null;
      }) ?? buildRuleBasedInsight(insightInput);
    } else {
      try {
        interpretation = await generateInterpretation(insightInput);
      } catch (err) {
        log.warn('metric-insight', 'AI call failed, using rule-based', { msg: (err as Error).message });
        interpretation = buildRuleBasedInsight(insightInput);
      }
    }

    // Formato legible-para-el-público del headline del drawer (palabra + número
    // de apoyo + tono). Single source: @eco/shared/format. `value`/`prevValue`
    // son crudos (0-1 para bhi/crisis); formatMetric hace toda la conversión.
    let valueDisplay: MetricDisplay;
    let deltaDisplay: DeltaDisplay;
    if (metric === 'volume') {
      const v = value ?? 0;
      valueDisplay = {
        word: v.toLocaleString('es-PR'), value: null, short: v.toLocaleString('es-PR'),
        raw: v, band: null, tone: 'neutral', color: 'var(--text-3)',
      };
      deltaDisplay = formatDelta(value, prevValue, { kind: 'percent', decimals: 0 });
    } else {
      valueDisplay = formatMetric(metric as BandedMetricKey, value);
      deltaDisplay = metric === 'crisis'
        ? formatDelta(value != null ? value * 100 : null, prevValue != null ? prevValue * 100 : null, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true })
        : metric === 'bhi'
          ? formatDelta(value != null ? toBhi10(value) : null, prevValue != null ? toBhi10(prevValue) : null, { kind: 'absolute', decimals: 1 })
          : metric === 'polarization'
            ? formatDelta(value, prevValue, { kind: 'absolute', decimals: 0, suffix: ' pts' })
            : formatDelta(value, prevValue, { kind: 'absolute', decimals: 1 }); // nss
    }

    const payload = {
      metric,
      label: METRIC_LABELS[metric],
      value: displayValue,
      band,
      deltaVsPrev: displayDelta,
      valueDisplay,
      deltaDisplay,
      windowDays: window.days,
      periodStart: startYmd,
      periodEnd: endYmd,
      series: displaySeries,
      historicalP25: displayP25,
      historicalP75: displayP75,
      topContributingTopics,
      interpretation,
      // Solo con motor: con la bandera vacía el payload es el de siempre.
      ...(composerVersion ? { composerVersion } : {}),
    };

    cacheSet(cacheKey, payload);
    return NextResponse.json(payload);
  } catch (err) {
    log.error('metric-insight', 'handler failed', { msg: (err as Error).message });
    return NextResponse.json({ error: 'metric-insight error', message: (err as Error).message }, { status: 500 });
  } finally {
    log.info('metric-insight', 'request complete', { latencyMs: Date.now() - t0, metric, period: periodKey });
  }
}

/**
 * Invoca Claude vía Bedrock. El SDK se carga dinámicamente para que el
 * bundler de Next.js no lo arrastre al build de páginas — sigue el mismo
 * patrón que `packages/shared/src/llm/calls.ts`.
 */
async function generateInterpretation(input: MetricInsightInput): Promise<string> {
  const { getBedrockClient } = await import('@/lib/bedrock-client');
  const { invokeClaudeWithTool } = await import('@eco/shared/src/llm');

  // Tool-use con input_schema en vez de invokeClaude + JSON.parse: Bedrock
  // garantiza el shape del input, así una comilla o salto sin escapar ya no
  // rompe el parser y hace caer silenciosamente el insight a rule-based
  // (feedback_bedrock_tool_use). El try/catch → buildRuleBasedInsight del caller
  // se conserva para fallos de red/modelo.
  const parsed = await invokeClaudeWithTool<{ interpretation?: string }>({
    task: 'web.metric-insight',
    client: getBedrockClient(),
    systemPrompt: METRIC_INSIGHT_SYSTEM_PROMPT,
    userPrompt: buildMetricInsightPrompt(input),
    maxTokens: 400,
    temperature: 0,
    tool: {
      name: 'emit_metric_insight',
      description: 'Emit the one-field metric interpretation.',
      input_schema: {
        type: 'object',
        properties: {
          interpretation: {
            type: 'string',
            description: '2-3 oraciones, ~60 palabras, con <strong> opcional en números y nombres propios.',
          },
        },
        required: ['interpretation'],
      },
    },
  });
  const raw = (parsed?.interpretation ?? '').trim();
  // Sanitize: permite solo <strong>.
  return raw.replace(/<(?!\/?strong\b)[^>]*>/gi, '').slice(0, 1200);
}

/**
 * Interpretación con el motor (perfil ligero). Devuelve null si el redactor
 * no produjo borrador: el caller usa entonces la interpretación por reglas.
 * La serie diaria fija la ventana del paquete de hechos (y los días que el
 * lint acepta); se carga solo en este camino.
 */
async function composeInterpretation(a: {
  agencyId: string;
  agency: { slug: string; name: string };
  metric: MetricKey;
  startYmd: string; endYmd: string; prevStartYmd: string; prevEndYmd: string;
  raw: number | null; prevRaw: number | null; band: MetricBand;
  p25: number | null; p75: number | null;
  topics: Array<{ name: string; share: number }>;
  totals: { negative: number; neutral: number; positive: number; total: number };
  prevTotals: { negative: number; neutral: number; positive: number; total: number };
  pool: PgClientLike;
}): Promise<string | null> {
  const [{ getComposerLlm }, { kpiComposerInput, composeKpi, kpiInterpretation }] = await Promise.all([
    import('@/lib/bedrock-client'),
    import('./composer'),
  ]);
  const series = await loadDailySentimentSeries(a.pool, a.agencyId, a.startYmd, a.endYmd);
  const input = kpiComposerInput({
    agencyId: a.agencyId, agencyName: a.agency.name, shortName: a.agency.slug.toUpperCase().slice(0, 6),
    metric: a.metric, startYmd: a.startYmd, endYmd: a.endYmd, prevStartYmd: a.prevStartYmd, prevEndYmd: a.prevEndYmd,
    raw: a.raw, prevRaw: a.prevRaw, band: a.band, p25: a.p25, p75: a.p75, topics: a.topics,
    totals: a.totals, prevTotals: a.prevTotals, dailySeries: series,
  });
  const r = await composeKpi(input, getComposerLlm());
  const c = r.composition;
  log.info('metric-insight', 'composer', {
    metric: a.metric, version: c.composerVersion, degraded: c.degraded, seconds: c.stageSeconds.total,
    corrector: c.correctorRan, safetyNet: c.safetyNetLog.length, errors: c.errors.slice(0, 3),
  });
  return kpiInterpretation(r);
}

/**
 * Interpretación de reglas para cuando Bedrock no está disponible. Texto
 * neutral y descriptivo, sin recomendaciones — mismo tono que el AI.
 */
function buildRuleBasedInsight(i: MetricInsightInput): string {
  const v = i.currentValue;
  const deltaSign = (i.deltaVsPrev ?? 0) > 0 ? 'subió' : (i.deltaVsPrev ?? 0) < 0 ? 'bajó' : 'se mantuvo';
  const deltaAbs = i.deltaVsPrev != null ? Math.abs(i.deltaVsPrev) : null;
  const deltaStr = deltaAbs != null ? `${deltaSign} <strong>${deltaAbs}</strong>` : 'no presenta cambio medible';
  const windowStr = `últimos ${i.windowDays} día${i.windowDays === 1 ? '' : 's'}`;
  if (i.metric === 'nss') {
    return `El sentimiento neto está en <strong>${v}</strong> (${i.band.toLowerCase()}) en los ${windowStr}, y ${deltaStr} puntos vs. la ventana anterior.`;
  }
  if (i.metric === 'crisis') {
    return `El riesgo de crisis está en <strong>${v}</strong>, banda <strong>${i.band}</strong>, en los ${windowStr}. ${deltaStr === 'no presenta cambio medible' ? 'Sin variación notable.' : `${deltaStr} puntos vs. la ventana anterior.`}`;
  }
  if (i.metric === 'volume') {
    return `Se registraron <strong>${v.toLocaleString('es-PR')}</strong> menciones en los ${windowStr}. ${deltaStr === 'no presenta cambio medible' ? 'Volumen estable vs. la ventana anterior.' : `Volumen ${deltaStr}% vs. la ventana anterior.`}`;
  }
  if (i.metric === 'bhi') {
    return `El Brand Health Index está en <strong>${v}</strong> de 10 (${i.band.toLowerCase()}) en los ${windowStr}. ${deltaStr === 'no presenta cambio medible' ? 'Sin movimiento medible.' : `${deltaStr} puntos vs. la ventana anterior.`}`;
  }
  return `La polarización está en <strong>${v}%</strong> (${i.band.toLowerCase()}) en los ${windowStr}. ${deltaStr === 'no presenta cambio medible' ? 'Sin variación medible.' : `${deltaStr} puntos vs. la ventana anterior.`}`;
}
