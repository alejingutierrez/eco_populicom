/**
 * Consulta del feed de Menciones (/api/eco-mentions): filtros de contenido,
 * orden, paginación y la rama «parecidas» (similar_to). La ruta resuelve la
 * agencia y llama a queryMentions; el SQL y los predicados de universo viven
 * aquí (ver apps/web/src/contracts/data-contract.test.ts).
 */
import { sql, eq, and, gte, lt, lte, desc, inArray } from 'drizzle-orm';
import type { getDb } from '@eco/database';
import {
  agencies,
  mentions,
  topics,
  subtopics,
  municipalities,
  mentionTopics,
  mentionMunicipalities,
} from '@eco/database';
import { sourceKey, sourceMatchTerms, resolveWindow, pertinentUniverseSql, universeFilterSql, type UniverseOptions } from '@eco/shared';
import { log } from '@/lib/log';
import { classifyVoice } from '@/lib/scorecard/voices';
import { universeOptsForAgencyId, universeLabel } from './universe-config';
import { deriveMentionKind, mentionKindExprSql, MENTION_KINDS, type MentionKind, type MentionKindAgency } from './kind';
import { loadParents, NO_PARENT, type ParentFields } from './parents';

type Db = ReturnType<typeof getDb>;

export interface MentionsQueryResult {
  status: 200 | 400;
  body: {
    mentions: unknown[];
    total: number;
    sentiment: { pos: number; neu: number; neg: number };
    similar?: true;
    error?: string;
    /**
     * WP-9a (aditivo): qué universo cuenta la LISTA. `includeLow` y `pertinence`
     * solo cambian la lista; `universeTotal` es el total del universo (sin
     * pertinencia baja) con los mismos filtros, para que el front rotule
     * «sin pertinencia baja» / «todas las pertinencias» sin tocar ninguna cifra
     * de gráfico.
     */
    universe?: { strict: boolean; label: string; includeLow: boolean; pertinence: string | null };
    universeTotal?: number;
    /**
     * La agencia ya tiene menciones evaluadas por la rúbrica v2 (hecho adverso
     * no nulo). El front ofrece el chip/filtro «con hecho adverso» solo si es
     * true: con la rúbrica apagada el filtro siempre daría una lista vacía.
     */
    adverseAvailable?: boolean;
  };
  /** Si la respuesta lleva `Cache-Control: no-store` (las de error y la de parecidas sin resultados no). */
  noStore: boolean;
}

/**
 * ¿La agencia ya tiene menciones evaluadas por la rúbrica v2 (`nlp_adverse_fact`
 * no nulo)? Sin eso el filtro «con hecho adverso» devolvería siempre una lista
 * vacía (NULL nunca cuenta como adverso), así que el front solo lo ofrece cuando
 * esto es true. Una consulta de existencia por agencia, con caché de 5 minutos
 * (encender la rúbrica en una agencia hace aparecer el control sin redeploy).
 */
const ADVERSE_TTL_MS = 5 * 60_000;
const adverseCache = new Map<string, { at: number; v: boolean }>();
export function clearAdverseCache(): void { adverseCache.clear(); }
async function hasAdverseEvaluations(db: Db, agencyId: string): Promise<boolean> {
  const hit = adverseCache.get(agencyId);
  if (hit && Date.now() - hit.at < ADVERSE_TTL_MS) return hit.v;
  let v = false;
  try {
    const r = await db
      .select({ one: sql<number>`1` })
      .from(mentions)
      .where(and(eq(mentions.agencyId, agencyId), sql`${mentions.nlpAdverseFact} IS NOT NULL`))
      .limit(1);
    v = r.length > 0;
  } catch {
    // El control es opcional: ante un fallo no se ofrece (y no se guarda en caché).
    return false;
  }
  adverseCache.set(agencyId, { at: Date.now(), v });
  return v;
}

function bad400(error: string): MentionsQueryResult {
  return {
    status: 400,
    body: { mentions: [], total: 0, sentiment: { pos: 0, neu: 0, neg: 0 }, error },
    noStore: false,
  };
}

/**
 * Espejo de parseCustomRange en /api/eco-data — interpreta from/to
 * (YYYY-MM-DD) como AST (UTC-4 sin DST) y devuelve cotas exactas en UTC.
 * Upper bound es exclusivo para alinearse con
 * `lt(mentions.publishedAt, untilExclusiveUtc)`.
 */
function parseCustomRange(
  fromParam: string | null,
  toParam: string | null,
): null | { from: string; to: string; sinceUtc: Date; untilExclusiveUtc: Date } {
  if (!fromParam || !toParam) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromParam) || !/^\d{4}-\d{2}-\d{2}$/.test(toParam)) return null;
  if (fromParam > toParam) return null;
  const sinceUtc = new Date(`${fromParam}T04:00:00.000Z`);
  const untilExclusiveUtc = new Date(`${toParam}T04:00:00.000Z`);
  untilExclusiveUtc.setUTCDate(untilExclusiveUtc.getUTCDate() + 1);
  if (Number.isNaN(sinceUtc.getTime()) || Number.isNaN(untilExclusiveUtc.getTime())) return null;
  return { from: fromParam, to: toParam, sinceUtc, untilExclusiveUtc };
}

/**
 * Ventana de un preset (`7D`, `3M`…) como bordes UTC, con `resolveWindow` de
 * @eco/shared: la misma que /api/eco-data, /api/overview y los drill-downs.
 */
export function presetRange(periodKey: string, now: Date = new Date()): NonNullable<ReturnType<typeof parseCustomRange>> {
  const w = resolveWindow({ period: periodKey, now }) ?? resolveWindow({ period: '1M', now })!;
  return parseCustomRange(w.startYmd, w.endYmd)!;
}

function pillFromSentiment(s: string | null): 'positivo' | 'neutral' | 'negativo' {
  if (s === 'positivo' || s === 'positive') return 'positivo';
  if (s === 'negativo' || s === 'negative') return 'negativo';
  return 'neutral';
}

// sourceKey vive en @eco/shared (compartido con eco-data/eco-geo). El filtro
// por fuente usa sourceMatchTerms — el reverso de sourceKey — para capturar
// TODAS las variantes de page_type (instagram + instagram_public, …), no solo
// el match exacto. Ver packages/shared/src/sources.ts.

/**
 * Construye la condición SQL "esta mención pertenece a la fuente `source`",
 * espejo exacto de sourceKey(). LOWER(COALESCE(page_type,'')) para normalizar,
 * substrings vía LIKE, exactos vía =. Para 'otros' niega el conjunto conocido.
 */
function sourceCondition(source: string) {
  const { negate, terms } = sourceMatchTerms(source);
  if (terms.length === 0) return null;
  const col = sql`LOWER(COALESCE(${mentions.pageType}, ''))`;
  const parts = terms.map((t) =>
    t.op === 'like' ? sql`${col} LIKE ${t.value}` : sql`${col} = ${t.value}`,
  );
  const joined = sql.join(parts, sql` OR `);
  return negate ? (sql`NOT (${joined})` as any) : (sql`(${joined})` as any);
}

/**
 * Sentimiento efectivo (nlp con fallback a bw), como el COALESCE de eco-data.
 * Se usa tanto para el filtro `sentiment=` como para el desglose pos/neu/neg
 * del header del modal, de modo que ambos cuadren con la card.
 */
const effectiveSentimentSql = sql<string | null>`COALESCE(${mentions.nlpSentiment}, ${mentions.bwSentiment})`;

/** Construye la condición SQL para `sentiment=positivo|neutral|negativo`. */
function sentimentCondition(sentiment: string) {
  if (sentiment === 'positivo') {
    return sql`${effectiveSentimentSql} IN ('positivo','positive')` as any;
  }
  if (sentiment === 'negativo') {
    return sql`${effectiveSentimentSql} IN ('negativo','negative')` as any;
  }
  if (sentiment === 'neutral') {
    // Espejo de pillFromSentiment: TODO lo que no es pos/neg (incl. NULL).
    return sql`(${effectiveSentimentSql} IS NULL OR ${effectiveSentimentSql} NOT IN ('positivo','positive','negativo','negative'))` as any;
  }
  return null;
}

function relativeTime(d: Date): string {
  const diff = Date.now() - d.getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  const day = Math.round(h / 24);
  return `hace ${day} d`;
}

/** Campos aditivos de WP-9a que lleva cada mención del feed (tipo, post padre, hecho adverso). */
export interface MentionExtras extends ParentFields {
  mentionKind: MentionKind;
  /** true = tipo derivado de los datos crudos (la columna aún no está poblada). */
  mentionKindDerived: boolean;
  /** Hecho adverso (rúbrica v2); null = no evaluado. */
  adverseFact: boolean | null;
}

interface ExtrasRow {
  id: string;
  url: string | null;
  bwGuid: string | null;
  pubType: string | null;
  pageType: string;
  author: string | null;
  publishedAt: Date;
  mentionKind: MentionKind | null;
  parentMentionId: string | null;
  nlpAdverseFact: boolean | null;
}

/**
 * Tipo, post padre y hecho adverso de las filas de UNA página del feed. El tipo
 * sale de la columna `mention_kind` si está poblada; si no, se deriva con la
 * lógica del lambda (kind.ts) — solo para las filas devueltas.
 */
export async function mentionExtras(
  db: Db,
  agencyId: string,
  ag: { slug: string; name: string | null } | null,
  rows: ExtrasRow[],
): Promise<Map<string, MentionExtras>> {
  const agency: MentionKindAgency | null = ag ? { slug: ag.slug, name: ag.name ?? '' } : null;
  const withKind = rows.map((m) => ({
    id: m.id,
    kind: (m.mentionKind ?? deriveMentionKind({ url: m.url, guid: m.bwGuid, pubType: m.pubType, pageType: m.pageType, author: m.author }, agency)) as MentionKind,
    derived: !m.mentionKind,
    row: m,
  }));
  const parents = await loadParents(
    db,
    agencyId,
    withKind.map((w) => ({
      id: w.id, kind: w.kind, publishedAt: new Date(w.row.publishedAt), parentMentionId: w.row.parentMentionId,
      url: w.row.url, guid: w.row.bwGuid, pubType: w.row.pubType, pageType: w.row.pageType, author: w.row.author,
    })),
  );
  const out = new Map<string, MentionExtras>();
  for (const w of withKind) {
    out.set(w.id, {
      mentionKind: w.kind,
      mentionKindDerived: w.derived,
      adverseFact: w.row.nlpAdverseFact ?? null,
      ...(parents.get(w.id) ?? NO_PARENT),
    });
  }
  return out;
}

/**
 * GET /api/eco-mentions
 * Query params (all optional):
 *   agency — slug (default resolves via resolveAgencyId)
 *   period — 1D/5D/1M/3M/6M/1A/Max (default 1M)
 *   sentiment — positivo | neutral | negativo
 *   source — facebook | twitter | news | instagram | youtube | blog
 *   pageType — exact page_type (override source mapping)
 *   topic — topic slug
 *   subtopic — subtopic name (exact)
 *   municipality — municipality slug
 *   region — region name
 *   emotion — emotion name (lowercase; matches any element of nlp_emotions array)
 *   dow — day-of-week 0..6 (Mon=0)
 *   hour — hour 0..23
 *   day — YYYY-MM-DD (día calendario AST; REEMPLAZA la ventana del período)
 *   pertinence — alta | media | baja (explicit; bypasses default exclude-low)
 *   includeLow — '1'/'true' to keep baja pertinencia in results (default excludes).
 *                Solo afecta la LISTA (y su total); nunca las cifras de los gráficos.
 *   mentionKind — article | agency_post | comment | third_party_post (varios, separados por coma)
 *   adverseFact — '1'/'true': solo menciones con hecho adverso; '0'/'false': sin hecho adverso
 *   minEngagement — number; keeps mentions con engagement_score >= N (viral filter)
 *   q — full-text search in title/snippet (multi-token AND)
 *   sortBy — recent (default) | engagement | relevance (relevance solo aplica con q)
 *   similar_to — mention id; returns coseno-neighbors (excluye filtros de contenido)
 *   id — mention id; devuelve solo esa mención (el mapa de atención la abre en el panel)
 *   limit — default 20, max 100
 *   offset — default 0
 */

export async function queryMentions(
  db: Db,
  ctx: { agencyId: string },
  searchParams: URLSearchParams,
): Promise<MentionsQueryResult> {
  const { agencyId } = ctx;
  const start = Date.now();
  // WP-9a: universo de la agencia (UNIVERSE_STRICT_AGENCIES; vacío = histórico).
  const uopts = await universeOptsForAgencyId(agencyId);
  const periodKey = searchParams.get('period') ?? '1M';
  const customRange = parseCustomRange(searchParams.get('from'), searchParams.get('to'));
  const limit = Math.min(100, Number(searchParams.get('limit') ?? '20'));
  const offset = Math.max(0, Number(searchParams.get('offset') ?? '0'));

  // Sin from/to, la ventana del preset es la MISMA del resto del producto
  // (`resolveWindow`: N días de Puerto Rico que terminan hoy; '1D' = ayer).
  // Antes era móvil —ahora − N×24 h, sin medianoche— y la lista traía de más
  // respecto del total del tablero: +1 a +43 menciones según la agencia y el
  // periodo (8-dic-2026; Gobernadora a 90 días, +43). Una clave desconocida
  // sigue cayendo a 30 días, como antes.
  const range = customRange ?? presetRange(periodKey);

  // similar_to: rama dedicada — devuelve coseno-vecinos de la mención fuente
  // dentro de la misma agencia, ignorando filtros de contenido. Si la mención
  // fuente no tiene embedding (aún por backfill), fallback a la lógica
  // existente filtrando por mismo topic. Con from/to se acota a esa ventana
  // (el drawer lo promete: shell.js MentionDrawer, «respeta la ventana»).
  const similarTo = searchParams.get('similar_to');
  if (similarTo && /^[0-9a-f-]{36}$/i.test(similarTo)) {
    return await handleSimilarTo(db, similarTo, agencyId, limit, customRange, uopts);
  }

  // `day=YYYY-MM-DD` acota a ese día calendario AST y REEMPLAZA la ventana
  // del período. Antes se intersectaba con la cota rolling derivada de
  // `period`, y clickear el primer día visible de un chart devolvía el día
  // recortado desde la hora actual (auditoría consistencia 2026-08, P0-3).
  const dayParam = searchParams.get('day');
  const day = dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) ? dayParam : null;

  const conditions: ReturnType<typeof eq>[] = [
    eq(mentions.agencyId, agencyId),
    eq(mentions.isDuplicate, false),
  ];
  const idParam = searchParams.get('id');
  if (idParam && /^[0-9a-f-]{36}$/i.test(idParam)) conditions.push(eq(mentions.id, idParam));
  if (day) {
    // AST es UTC-4 todo el año (sin DST): bordes del día con offset explícito.
    conditions.push(gte(mentions.publishedAt, new Date(day + 'T00:00:00-04:00')));
    conditions.push(lte(mentions.publishedAt, new Date(day + 'T23:59:59.999-04:00')));
  } else {
    conditions.push(gte(mentions.publishedAt, range.sinceUtc));
    conditions.push(lt(mentions.publishedAt, range.untilExclusiveUtc));
  }

  // Sentimiento EFECTIVO: COALESCE(nlp, bw) + bilingüe (nlp en español,
  // bw en inglés), idéntico al pillFromSentiment/effectiveSentimentSql de la
  // card en eco-data. Filtrar solo nlp_sentiment='negativo' (como antes)
  // devolvía 0 cuando la mención tenía NLP null pero bw='negative' — el mismo
  // "sale 0" que el bug de fuente, latente en ventanas largas (1A/Max).
  const sentiment = searchParams.get('sentiment');
  if (sentiment) {
    const cond = sentimentCondition(sentiment);
    if (cond) conditions.push(cond);
  }

  // Default: excluye 'baja' pertinencia. Si el caller pasa `pertinence` explícito
  // o `includeLow=1`, no aplica el filtro (compat con drawer y slices de debug).
  //
  // WP-9a: con `strictUniverse` (alta/media; NULL fuera, P1) la condición sale de
  // universe.ts. `includeLow` y `pertinence` solo cambian la LISTA: el total del
  // universo se calcula aparte (`universeTotal`) para rotularlo.
  const pertinence = searchParams.get('pertinence');
  const includeLow = searchParams.get('includeLow');
  const includeLowOn = !!includeLow && (includeLow === '1' || includeLow.toLowerCase() === 'true');
  let pertCond: any = null;
  if (pertinence) {
    pertCond = eq(mentions.nlpPertinence, pertinence);
  } else if (!includeLowOn) {
    pertCond = uopts.strictUniverse
      ? sql.raw(pertinentUniverseSql('mentions.'))
      : sql`(${mentions.nlpPertinence} IS NULL OR ${mentions.nlpPertinence} <> 'baja')`;
  } else if (uopts.strictUniverse) {
    pertCond = sql.raw(universeFilterSql({ ...uopts, includeLowPertinence: true }, 'mentions.').replace(/^AND /, ''));
  }
  if (pertCond) conditions.push(pertCond as any);

  // Agencia (slug y nombre): la usan el filtro de tipo, la derivación del tipo y
  // la voz de cada mención. Se consulta UNA vez y solo cuando hace falta.
  let agCache: { slug: string; name: string | null } | null | undefined;
  const getAgency = async () => {
    if (agCache === undefined) {
      const [r] = await db.select({ slug: agencies.slug, name: agencies.name }).from(agencies).where(eq(agencies.id, agencyId)).limit(1);
      agCache = r ?? null;
    }
    return agCache;
  };

  // adverseFact (spec 6.2/11.5): chip y filtro «con hecho adverso». NULL = no
  // evaluado por la rúbrica v2: nunca cuenta como hecho adverso.
  const adverseParam = searchParams.get('adverseFact');
  if (adverseParam === '1' || adverseParam?.toLowerCase() === 'true') {
    conditions.push(sql`${mentions.nlpAdverseFact} IS TRUE` as any);
  } else if (adverseParam === '0' || adverseParam?.toLowerCase() === 'false') {
    conditions.push(sql`${mentions.nlpAdverseFact} IS NOT TRUE` as any);
  }

  // mentionKind (spec 5.1/11.5): columna si está poblada; si no, derivada con la
  // lógica del lambda (kind.ts). Solo se evalúa sobre filas ya acotadas por agencia y ventana.
  const kindParam = searchParams.get('mentionKind');
  if (kindParam) {
    const wanted = kindParam.split(',').map((k) => k.trim()).filter(Boolean);
    if (wanted.length === 0 || wanted.some((k) => !(MENTION_KINDS as readonly string[]).includes(k))) {
      return bad400('invalid mentionKind');
    }
    const ag = await getAgency();
    const expr = mentionKindExprSql(ag ? { slug: ag.slug, name: ag.name ?? '' } : null);
    conditions.push(sql`${expr} IN (${sql.join(wanted.map((k) => sql`${k}`), sql`, `)})` as any);
  }

  // minEngagement: usado por la card "Virales" del MentionsScreen.
  const minEngagementRaw = searchParams.get('minEngagement');
  if (minEngagementRaw && !isNaN(Number(minEngagementRaw))) {
    const minE = Math.max(0, Number(minEngagementRaw));
    if (minE > 0) conditions.push(sql`${mentions.engagementScore} >= ${minE}` as any);
  }

  const pageTypeParam = searchParams.get('pageType');
  if (pageTypeParam) {
    conditions.push(eq(mentions.pageType, pageTypeParam));
  } else {
    const source = searchParams.get('source');
    if (source) {
      // Captura TODAS las variantes de page_type que sourceKey() agruparía bajo
      // esta fuente (instagram + instagram_public, facebook + facebook_public,
      // bluesky, tumblr, …). Antes usaba match exacto y devolvía 0/undercount.
      const cond = sourceCondition(source);
      if (cond) conditions.push(cond);
    }
  }

  // Full-text search: split the query into whitespace-separated tokens and
  // require EACH token to appear in title OR snippet (AND across tokens). El
  // ILIKE ingenuo de la cadena completa fallaba con multi-palabra ("ayuda
  // federal" no encontraba "ayuda económica federal"). Cap a 8 tokens para
  // que una query absurda no infle el plan. Tokens muy cortos (<2) se ignoran.
  const q = searchParams.get('q');
  const qTokens = q
    ? q.trim().split(/\s+/).filter((t) => t.length >= 2).slice(0, 8)
    : [];
  for (const tok of qTokens) {
    const like = '%' + tok + '%';
    // Búsqueda por texto Y por URL/dominio: cada token matchea título/snippet o
    // url/original_url/domain. Pegar una URL (un solo token sin espacios) o un
    // dominio ('elnuevodia.com') ahora devuelve esas menciones. (domain está
    // indexado; url/original_url hacen seq-scan — aceptable al volumen actual.)
    conditions.push(sql`(${mentions.title} ILIKE ${like} OR ${mentions.snippet} ILIKE ${like} OR ${mentions.url} ILIKE ${like} OR ${mentions.originalUrl} ILIKE ${like} OR ${mentions.domain} ILIKE ${like})` as any);
  }

  const emotion = searchParams.get('emotion');
  if (emotion) {
    // nlpEmotions is jsonb array; use @> with a JSON array containing lowercase emotion
    conditions.push(sql`${mentions.nlpEmotions} @> ${JSON.stringify([emotion.toLowerCase()])}::jsonb` as any);
  }

  // The `published_at` column is stored in UTC, but the dashboard thinks in
  // Puerto Rico local time (AST, UTC-4). Convert before extracting weekday /
  // hour, and treat day=YYYY-MM-DD as a local calendar day.
  const dow = searchParams.get('dow');
  if (dow !== null && dow !== '') {
    const uiDow = Number(dow); // Mon=0..Sun=6
    const pgDow = (uiDow + 1) % 7; // Postgres: Sun=0..Sat=6
    conditions.push(sql`EXTRACT(DOW FROM (${mentions.publishedAt} AT TIME ZONE 'America/Puerto_Rico')) = ${pgDow}` as any);
  }

  const hour = searchParams.get('hour');
  if (hour !== null && hour !== '') {
    conditions.push(sql`EXTRACT(HOUR FROM (${mentions.publishedAt} AT TIME ZONE 'America/Puerto_Rico')) = ${Number(hour)}` as any);
  }

  // Defensive validation — Drizzle parameterizes these, but shaped slugs
  // keep garbage out of the query plan and make bad input fail fast.
  const SLUG = /^[a-z0-9][a-z0-9\-]{0,60}$/;
  const isSlug = (s: string | null) => !!s && SLUG.test(s);
  const region = searchParams.get('region');
  const municipalitySlug = searchParams.get('municipality');
  const topicSlug = searchParams.get('topic');
  const subtopicName = searchParams.get('subtopic');
  if (municipalitySlug && !isSlug(municipalitySlug)) return bad400('invalid municipality');
  if (topicSlug && !isSlug(topicSlug)) return bad400('invalid topic');
  if (region && region.length > 60) return bad400('invalid region');
  if (subtopicName && subtopicName.length > 120) return bad400('invalid subtopic');

  // Filtros de tópico/subtópico/municipio/región como EXISTS correlacionado
  // (PK mention_id,… de las tablas puente). Antes se cargaban TODOS los ids que
  // tocaban el tópico/municipio —de cualquier agencia y fecha— y se mandaban de
  // vuelta en un IN(...) de 21k–24k parámetros (QA 2026-10-23, M14).
  //
  // El slug del tópico y el nombre del subtópico se escopan a la agencia: NO son
  // únicos globalmente (`uq_topic_agency_slug`). `criticas-controversias` existe
  // en ddecpr y en gobernadora, y el `(SELECT id FROM topics WHERE slug=…)` de
  // topicMode=primary devolvía 2 filas → 500 → el modal decía «0 menciones»
  // (QA 2026-10-23, M1; ídem el subtópico «Pugna Fortaleza vs Senado»).
  if (topicSlug) {
    // topicMode=primary: solo menciones cuyo TOP-CONFIDENCE topic = topicSlug.
    // Hace que el conteo del modal coincida con el "count" mostrado en el
    // Overview, Scorecard y TopicsScreen (que también es top-confidence).
    // topicMode=all (default): cualquier mención que toque ese tópico, sin
    // importar la confianza — comportamiento histórico, útil para ver TODA
    // la cobertura de un tópico aunque sea secundario.
    const topicMode = searchParams.get('topicMode') === 'primary' ? 'primary' : 'all';
    if (topicMode === 'primary') {
      // Mismo desempate que antes (confidence DESC NULLS LAST, topic_id ASC).
      conditions.push(sql`(
        SELECT mt.topic_id FROM mention_topics mt
         WHERE mt.mention_id = ${mentions.id}
         ORDER BY mt.confidence DESC NULLS LAST, mt.topic_id ASC
         LIMIT 1
      ) = (SELECT t.id FROM topics t WHERE t.slug = ${topicSlug} AND t.agency_id = ${agencyId}::uuid)` as any);
    } else {
      conditions.push(sql`EXISTS (
        SELECT 1 FROM mention_topics mt
          JOIN topics t ON t.id = mt.topic_id
         WHERE mt.mention_id = ${mentions.id}
           AND t.slug = ${topicSlug} AND t.agency_id = ${agencyId}::uuid
      )` as any);
    }
  }

  // MET-04: con topicMode=primary el subtópico es el de la fila PRINCIPAL de la
  // mención (la misma de la que sale el conteo de SUBTOPICS en /api/eco-data).
  if (subtopicName && searchParams.get('topicMode') === 'primary') {
    conditions.push(sql`(
      SELECT mt.subtopic_id FROM mention_topics mt
       WHERE mt.mention_id = ${mentions.id}
       ORDER BY mt.confidence DESC NULLS LAST, mt.topic_id ASC
       LIMIT 1
    ) IN (SELECT s.id FROM subtopics s JOIN topics t ON t.id = s.topic_id
           WHERE s.name = ${subtopicName} AND t.agency_id = ${agencyId}::uuid)` as any);
  } else if (subtopicName) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM mention_topics mt
        JOIN subtopics s ON s.id = mt.subtopic_id
        JOIN topics t ON t.id = s.topic_id
       WHERE mt.mention_id = ${mentions.id}
         AND s.name = ${subtopicName} AND t.agency_id = ${agencyId}::uuid
    )` as any);
  }

  if (municipalitySlug) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM mention_municipalities mm
        JOIN municipalities mu ON mu.id = mm.municipality_id
       WHERE mm.mention_id = ${mentions.id} AND mu.slug = ${municipalitySlug}
    )` as any);
  } else if (region) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM mention_municipalities mm
        JOIN municipalities mu ON mu.id = mm.municipality_id
       WHERE mm.mention_id = ${mentions.id} AND mu.region = ${region}
    )` as any);
  }

  const whereClause = and(...conditions);

  // Total count (for pagination + slice summary)
  const [{ total }] = await db
    .select({ total: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(mentions)
    .where(whereClause);

  // Total del UNIVERSO con los mismos filtros pero sin el de pertinencia de la
  // lista: lo que el toggle «incluir pertinencia baja» NUNCA altera. Solo se
  // consulta cuando la lista difiere del universo (includeLow o `pertinence`).
  let universeTotal = Number(total);
  if (includeLowOn || pertinence) {
    const universeCond = uopts.strictUniverse
      ? sql.raw(pertinentUniverseSql('mentions.'))
      : sql`(${mentions.nlpPertinence} IS NULL OR ${mentions.nlpPertinence} <> 'baja')`;
    const [u] = await db
      .select({ total: sql<number>`COUNT(*)`.mapWith(Number) })
      .from(mentions)
      .where(and(...conditions.filter((c) => c !== pertCond), universeCond as any));
    universeTotal = Number(u?.total ?? 0);
  }

  // Sentiment breakdown for the slice — sentimiento efectivo (COALESCE nlp/bw)
  // para que el desglose del header cuadre con la card y con el filtro.
  const sentAgg = await db
    .select({ s: effectiveSentimentSql, c: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(mentions)
    .where(whereClause)
    .groupBy(effectiveSentimentSql);

  const sentCounts = { pos: 0, neu: 0, neg: 0 };
  for (const r of sentAgg) {
    const k = pillFromSentiment(r.s);
    const bucket = k === 'positivo' ? 'pos' : k === 'negativo' ? 'neg' : 'neu';
    sentCounts[bucket] += Number(r.c);
  }

  // sortBy controla el orden del feed. Antes el endpoint SIEMPRE ordenaba por
  // published_at desc y el control "Ordenar por" del MentionsScreen era UI
  // muerta. Ahora:
  //   recent     — más recientes primero (default).
  //   engagement — mayor engagement primero, desempate por recencia.
  //   relevance  — (solo con q) prioriza coincidencias en el título sobre las
  //                que solo matchean en el snippet, desempate por recencia.
  const sortBy = searchParams.get('sortBy') ?? 'recent';
  let orderByClause: any[];
  if (sortBy === 'engagement') {
    orderByClause = [desc(mentions.engagementScore), desc(mentions.publishedAt)];
  } else if (sortBy === 'relevance' && qTokens.length > 0) {
    const titleCases = qTokens.map(
      (tok) => sql`(CASE WHEN ${mentions.title} ILIKE ${'%' + tok + '%'} THEN 1 ELSE 0 END)`,
    );
    const titleScore = sql.join(titleCases, sql` + `);
    orderByClause = [desc(sql`(${titleScore})`), desc(mentions.publishedAt)];
  } else {
    orderByClause = [desc(mentions.publishedAt)];
  }

  // Page of mentions
  const rows = await db
    .select({
      id: mentions.id,
      title: mentions.title,
      snippet: mentions.snippet,
      domain: mentions.domain,
      pageType: mentions.pageType,
      author: mentions.author,
      authorFullname: mentions.authorFullname,
      nlpSentiment: mentions.nlpSentiment,
      bwSentiment: mentions.bwSentiment,
      nlpPertinence: mentions.nlpPertinence,
      nlpEmotions: mentions.nlpEmotions,
      nlpSummary: mentions.nlpSummary,
      engagementScore: mentions.engagementScore,
      likes: mentions.likes,
      comments: mentions.comments,
      shares: mentions.shares,
      reachEstimate: mentions.reachEstimate,
      publishedAt: mentions.publishedAt,
      url: mentions.url,
      mediaUrls: mentions.mediaUrls,
      authorAvatarUrl: mentions.authorAvatarUrl,
      resolvedImageUrl: mentions.resolvedImageUrl,
      // WP-9a: tipo, post padre y hecho adverso (spec 5.1, 7, 6.2).
      bwGuid: mentions.bwGuid,
      pubType: mentions.pubType,
      mentionKind: mentions.mentionKind,
      parentMentionId: mentions.parentMentionId,
      nlpAdverseFact: mentions.nlpAdverseFact,
    })
    .from(mentions)
    .where(whereClause)
    .orderBy(...orderByClause)
    .limit(limit)
    .offset(offset);

  // Resolve topic + municipality per mention in a batch
  const ids = rows.map((r) => r.id);
  const tRows = ids.length > 0 ? await db
    .select({
      mentionId: mentionTopics.mentionId,
      topicSlug: topics.slug,
      topicName: topics.name,
      subName: subtopics.name,
      confidence: mentionTopics.confidence,
    })
    .from(mentionTopics)
    .leftJoin(topics, eq(topics.id, mentionTopics.topicId))
    .leftJoin(subtopics, eq(subtopics.id, mentionTopics.subtopicId))
    .where(inArray(mentionTopics.mentionId, ids)) : [];

  const mRows = ids.length > 0 ? await db
    .select({
      mentionId: mentionMunicipalities.mentionId,
      muniName: municipalities.name,
      region: municipalities.region,
      lat: municipalities.latitude,
      lon: municipalities.longitude,
    })
    .from(mentionMunicipalities)
    .innerJoin(municipalities, eq(municipalities.id, mentionMunicipalities.municipalityId))
    .where(inArray(mentionMunicipalities.mentionId, ids)) : [];

  // Una mención puede tener varios topics; nos quedamos con el topic de mayor
  // confidence como "principal" y exponemos esa confianza al UI (el panel de
  // detalle muestra UN tópico con su confianza).
  const topicByMention = new Map<string, { topic: string; topicName: string; subtopics: string[]; confidence: number | null }>();
  for (const r of tRows) {
    if (!r.topicSlug) continue;
    const conf = typeof r.confidence === 'number' ? r.confidence : null;
    const existing = topicByMention.get(r.mentionId);
    if (!existing) {
      topicByMention.set(r.mentionId, { topic: r.topicSlug, topicName: r.topicName ?? r.topicSlug, subtopics: [], confidence: conf });
    } else if (conf != null && (existing.confidence == null || conf > existing.confidence)) {
      existing.topic = r.topicSlug;
      existing.topicName = r.topicName ?? r.topicSlug;
      existing.confidence = conf;
    }
    if (r.subName) topicByMention.get(r.mentionId)!.subtopics.push(r.subName);
  }
  const muniByMention = new Map<string, { name: string; region: string; coords: [number, number] }>();
  for (const r of mRows) {
    if (!muniByMention.has(r.mentionId)) {
      muniByMention.set(r.mentionId, {
        name: r.muniName,
        region: r.region,
        coords: [Number(r.lat), Number(r.lon)],
      });
    }
  }

  // Quién publica cada mención (la agencia, prensa, gobierno y política,
  // ciudadanía): la misma clasificación que «Quién habló» del Scorecard.
  const ag = await getAgency();
  const extras = await mentionExtras(db, agencyId, ag, rows);
  const out = rows.map((m) => {
    const tp = topicByMention.get(m.id);
    const mu = muniByMention.get(m.id);
    // Igual que en /api/eco-data: cuando title está vacío (LinkedIn/Tumblr/
    // tweets), el contenido real vive en snippet. Sin este fallback el feed
    // renderiza filas en blanco. La búsqueda full-text ya cubre ambos campos.
    const title = (m.title && m.title.trim()) || (m.snippet && m.snippet.trim()) || '';
    return {
      id: m.id,
      title,
      snippet: m.snippet ?? '',
      domain: m.domain ?? '',
      source: sourceKey(m.pageType),
      author: m.authorFullname ?? m.author ?? '',
      sentiment: pillFromSentiment(m.nlpSentiment ?? m.bwSentiment),
      pertinence: m.nlpPertinence ?? 'media',
      engagement: Number(m.engagementScore ?? 0),
      likes: Number(m.likes ?? 0),
      comments: Number(m.comments ?? 0),
      shares: Number(m.shares ?? 0),
      reach: Number(m.reachEstimate ?? 0),
      publishedAt: relativeTime(new Date(m.publishedAt)),
      publishedAtIso: new Date(m.publishedAt).toISOString(),
      voice: classifyVoice({ author: m.author, author_fullname: m.authorFullname, domain: m.domain, page_type: m.pageType }, ag?.slug ?? '', ag?.name ?? null).cat,
      emotions: (m.nlpEmotions ?? []).map((e) => e.toLowerCase()),
      topic: tp?.topic ?? '',
      topicName: tp?.topicName ?? '',
      topicConfidence: tp?.confidence ?? null,
      subtopics: tp?.subtopics ?? [],
      municipality: mu?.name ?? '',
      region: mu?.region ?? '',
      coords: mu?.coords,
      url: m.url,
      summary: m.nlpSummary ?? null,
      image: m.resolvedImageUrl ?? m.mediaUrls?.[0] ?? null,
      avatar: m.authorAvatarUrl ?? null,
      ...extras.get(m.id),
    };
  });

  const adverseAvailable = await hasAdverseEvaluations(db, agencyId);

  log.info('eco-mentions', 'request complete', { latencyMs: Date.now() - start, total: Number(total) });
  return {
    status: 200,
    body: {
      mentions: out,
      total: Number(total),
      sentiment: sentCounts,
      universe: { strict: !!uopts.strictUniverse, label: universeLabel(uopts, includeLowOn), includeLow: includeLowOn, pertinence: pertinence ?? null },
      universeTotal,
      adverseAvailable,
    },
    noStore: true,
  };
}

/**
 * Devuelve los vecinos coseno-más-cercanos a `sourceId` dentro de la misma
 * agencia. Si la mención fuente no tiene embedding (backfill pendiente),
 * fallback al comportamiento previo: menciones del mismo topic principal.
 */
async function handleSimilarTo(
  db: Db,
  sourceId: string,
  agencyId: string,
  limit: number,
  range: { sinceUtc: Date; untilExclusiveUtc: Date } | null,
  uopts?: UniverseOptions,
): Promise<MentionsQueryResult> {
  const k = Math.min(20, Math.max(1, limit));
  // Mismo universo que el feed (sin pertinencia baja) y, con from/to, la misma
  // ventana. Antes el drawer de «relacionadas» de una mención de 7D en DF
  // devolvía vecinos de hace 2–3 semanas (QA 2026-10-23, M11). Medido: el
  // planner sigue usando agency/published_at y devuelve los k vecinos completos.
  // WP-9a: con `strictUniverse`, alta/media (universe.ts).
  const pertScope = uopts?.strictUniverse
    ? sql.raw(pertinentUniverseSql('n.'))
    : sql`(n.nlp_pertinence IS NULL OR n.nlp_pertinence <> 'baja')`;
  const nbrScope = sql`${pertScope}${
    range ? sql` AND n.published_at >= ${range.sinceUtc.toISOString()}::timestamptz AND n.published_at < ${range.untilExclusiveUtc.toISOString()}::timestamptz` : sql``
  }`;

  // 1) ¿La mención fuente tiene embedding? Si no, fallback inmediato.
  // Cast explícito a uuid: Drizzle parametriza strings como text por defecto y
  // PostgreSQL no siempre hace cast implícito text→uuid en el contexto de un
  // operador vectorial (`<=>`). Sin ::uuid la query corre pero no encuentra
  // matches.
  const srcRaw = await db.execute(sql`
    SELECT m.id::text AS id,
           (m.embedding IS NOT NULL) AS has_embedding,
           m.agency_id::text AS agency_id
      FROM mentions m
     WHERE m.id = ${sourceId}::uuid
     LIMIT 1
  `);
  const srcRows = (Array.isArray(srcRaw) ? srcRaw : ((srcRaw as any).rows ?? [])) as Array<{
    id: string; has_embedding: boolean; agency_id: string;
  }>;
  log.info('eco-mentions', 'similar_to lookup', {
    sourceId,
    agencyId,
    srcFound: srcRows.length,
    hasEmbedding: srcRows[0]?.has_embedding ?? null,
    srcAgencyId: srcRows[0]?.agency_id ?? null,
  });
  if (srcRows.length === 0 || srcRows[0].agency_id !== agencyId) {
    return { status: 200, body: { mentions: [], total: 0, sentiment: { pos: 0, neu: 0, neg: 0 }, similar: true }, noStore: false };
  }

  let neighborIds: string[] = [];

  if (srcRows[0].has_embedding) {
    // pgvector: <=> es la distancia coseno (menor = más similar).
    const nbrRaw = await db.execute(sql`
      SELECT n.id::text AS id
        FROM mentions n, mentions s
       WHERE s.id = ${sourceId}::uuid
         AND n.agency_id = ${agencyId}::uuid
         AND n.is_duplicate = false
         AND n.id <> s.id
         AND n.embedding IS NOT NULL
         AND ${nbrScope}
       ORDER BY n.embedding <=> s.embedding
       LIMIT ${k}
    `);
    const rows = (Array.isArray(nbrRaw) ? nbrRaw : ((nbrRaw as any).rows ?? [])) as Array<{ id: string }>;
    neighborIds = rows.map((r) => r.id);
    log.info('eco-mentions', 'similar_to cosine', { sourceId, neighbors: neighborIds.length });
  }

  // Fallback / complemento: si no hay embedding o hubo cero vecinos, usar
  // mismo topic principal (orden por publishedAt DESC).
  if (neighborIds.length === 0) {
    const fbRaw = await db.execute(sql`
      WITH src AS (
        SELECT mt.topic_id, m.published_at
          FROM mentions m
          JOIN mention_topics mt ON mt.mention_id = m.id
         WHERE m.id = ${sourceId}::uuid
         ORDER BY mt.confidence DESC NULLS LAST
         LIMIT 1
      )
      SELECT n.id::text AS id
        FROM mentions n
        JOIN mention_topics nt ON nt.mention_id = n.id
        JOIN src ON src.topic_id = nt.topic_id
       WHERE n.agency_id = ${agencyId}::uuid
         AND n.is_duplicate = false
         AND n.id <> ${sourceId}::uuid
         AND ${nbrScope}
       ORDER BY n.published_at DESC
       LIMIT ${k}
    `);
    const rows = (Array.isArray(fbRaw) ? fbRaw : ((fbRaw as any).rows ?? [])) as Array<{ id: string }>;
    neighborIds = rows.map((r) => r.id);
    log.info('eco-mentions', 'similar_to fallback-topic', { sourceId, neighbors: neighborIds.length });
  }

  if (neighborIds.length === 0) {
    return { status: 200, body: { mentions: [], total: 0, sentiment: { pos: 0, neu: 0, neg: 0 }, similar: true }, noStore: false };
  }

  // 2) Hidrata los neighbors usando el mismo shape de respuesta.
  const rows = await db
    .select({
      id: mentions.id,
      title: mentions.title,
      snippet: mentions.snippet,
      domain: mentions.domain,
      pageType: mentions.pageType,
      author: mentions.author,
      authorFullname: mentions.authorFullname,
      nlpSentiment: mentions.nlpSentiment,
      bwSentiment: mentions.bwSentiment,
      nlpPertinence: mentions.nlpPertinence,
      nlpEmotions: mentions.nlpEmotions,
      nlpSummary: mentions.nlpSummary,
      engagementScore: mentions.engagementScore,
      likes: mentions.likes,
      comments: mentions.comments,
      shares: mentions.shares,
      publishedAt: mentions.publishedAt,
      url: mentions.url,
      mediaUrls: mentions.mediaUrls,
      authorAvatarUrl: mentions.authorAvatarUrl,
      resolvedImageUrl: mentions.resolvedImageUrl,
      bwGuid: mentions.bwGuid,
      pubType: mentions.pubType,
      mentionKind: mentions.mentionKind,
      parentMentionId: mentions.parentMentionId,
      nlpAdverseFact: mentions.nlpAdverseFact,
    })
    .from(mentions)
    .where(inArray(mentions.id, neighborIds));

  // Preserva el orden de neighborIds (cercanía coseno).
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = neighborIds.map((id) => byId.get(id)).filter(Boolean) as typeof rows;

  const ids = ordered.map((r) => r.id);
  const tRows = ids.length > 0 ? await db
    .select({
      mentionId: mentionTopics.mentionId,
      topicSlug: topics.slug,
      topicName: topics.name,
      subName: subtopics.name,
      confidence: mentionTopics.confidence,
    })
    .from(mentionTopics)
    .leftJoin(topics, eq(topics.id, mentionTopics.topicId))
    .leftJoin(subtopics, eq(subtopics.id, mentionTopics.subtopicId))
    .where(inArray(mentionTopics.mentionId, ids)) : [];

  const mRows = ids.length > 0 ? await db
    .select({
      mentionId: mentionMunicipalities.mentionId,
      muniName: municipalities.name,
      region: municipalities.region,
      lat: municipalities.latitude,
      lon: municipalities.longitude,
    })
    .from(mentionMunicipalities)
    .innerJoin(municipalities, eq(municipalities.id, mentionMunicipalities.municipalityId))
    .where(inArray(mentionMunicipalities.mentionId, ids)) : [];

  const topicByMention = new Map<string, { topic: string; topicName: string; subtopics: string[]; confidence: number | null }>();
  for (const r of tRows) {
    if (!r.topicSlug) continue;
    const conf = typeof r.confidence === 'number' ? r.confidence : null;
    const existing = topicByMention.get(r.mentionId);
    if (!existing) {
      topicByMention.set(r.mentionId, { topic: r.topicSlug, topicName: r.topicName ?? r.topicSlug, subtopics: [], confidence: conf });
    } else if (conf != null && (existing.confidence == null || conf > existing.confidence)) {
      existing.topic = r.topicSlug;
      existing.topicName = r.topicName ?? r.topicSlug;
      existing.confidence = conf;
    }
    if (r.subName) topicByMention.get(r.mentionId)!.subtopics.push(r.subName);
  }
  const muniByMention = new Map<string, { name: string; region: string; coords: [number, number] }>();
  for (const r of mRows) {
    if (!muniByMention.has(r.mentionId)) {
      muniByMention.set(r.mentionId, {
        name: r.muniName,
        region: r.region,
        coords: [Number(r.lat), Number(r.lon)],
      });
    }
  }

  const [simAg] = await db.select({ slug: agencies.slug, name: agencies.name }).from(agencies).where(eq(agencies.id, agencyId)).limit(1);
  const extras = await mentionExtras(db, agencyId, simAg ?? null, ordered);
  const out = ordered.map((m) => {
    const tp = topicByMention.get(m.id);
    const mu = muniByMention.get(m.id);
    const title = (m.title && m.title.trim()) || (m.snippet && m.snippet.trim()) || '';
    return {
      id: m.id,
      title,
      snippet: m.snippet ?? '',
      domain: m.domain ?? '',
      source: sourceKey(m.pageType),
      author: m.authorFullname ?? m.author ?? '',
      sentiment: pillFromSentiment(m.nlpSentiment ?? m.bwSentiment),
      pertinence: m.nlpPertinence ?? 'media',
      engagement: Number(m.engagementScore ?? 0),
      likes: Number(m.likes ?? 0),
      comments: Number(m.comments ?? 0),
      shares: Number(m.shares ?? 0),
      publishedAt: relativeTime(new Date(m.publishedAt)),
      emotions: (m.nlpEmotions ?? []).map((e) => e.toLowerCase()),
      topic: tp?.topic ?? '',
      topicName: tp?.topicName ?? '',
      topicConfidence: tp?.confidence ?? null,
      subtopics: tp?.subtopics ?? [],
      municipality: mu?.name ?? '',
      region: mu?.region ?? '',
      coords: mu?.coords,
      url: m.url,
      summary: m.nlpSummary ?? null,
      image: m.resolvedImageUrl ?? m.mediaUrls?.[0] ?? null,
      avatar: m.authorAvatarUrl ?? null,
      ...extras.get(m.id),
    };
  });
  return {
    status: 200,
    body: { mentions: out, total: out.length, sentiment: { pos: 0, neu: 0, neg: 0 }, similar: true },
    noStore: true,
  };
}
