/**
 * Lente ciudadano de la vista de gabinete (C3, dic-2026): la conversación en
 * REDES de las agencias del alcance, leída por categoría ciudadana y no por
 * agencia. Funciones puras + la carga de filas; la ruta `/api/exec-overview`
 * pone el permiso, el alcance y la ventana, que son los del gabinete.
 *
 * LO QUE HAY QUE SABER ANTES DE TOCARLO (medido el 8-dic-2026, 30 días):
 *
 *  · «REDES» NO ES «LA GENTE». De 3.002 publicaciones pertinentes en redes,
 *    la mayor parte son páginas de medios, de partidos, de municipios y de las
 *    propias agencias. Las de personas (comentarios y cuentas personales) son
 *    unas 250 en DDEC, 100 en DF y 130 en Gobernadora. Por eso el lente abre
 *    con el denominador —cuántas publicaciones, cuántas de personas— y cada
 *    categoría enseña las dos cifras. Un «qué reclama la gente» sobre el total
 *    de redes sería, sobre todo, lo que publican los medios.
 *  · LAS INTERACCIONES SÍ SON DE LA GENTE: los «me gusta», comentarios y veces
 *    compartido de una publicación de un medio los pone el público. Van al
 *    lado, como la otra medida de cuánto mueve un tema.
 *  · SIN DOBLE CONTEO ENTRE AGENCIAS. Las menciones son únicas por
 *    `(agency_id, bw_resource_id)`: la misma publicación puede estar una vez
 *    por agencia (149 de 3.002). Aquí se cuenta una vez por categoría, por su
 *    id de recurso, y se anota en cuántas agencias aparece.
 *  · UNA PUBLICACIÓN PUEDE TOCAR VARIAS CATEGORÍAS (2.008 de 3.002 tienen más
 *    de un tópico): cuenta en cada una, así que las categorías no suman el
 *    total. El total va aparte.
 *  · NO SE NOMBRA A PARTICULARES: el lente no devuelve autores.
 */
import {
  AGENCY_OWN_VOICES, AGENCY_SHORT_LABEL, addDaysYmd, isMediaMention, isOwnVoice, universeFilterSql, voiceKey,
  POLITICS_VOICES, VOICE_LABELS, foldText, type UniverseOptions,
} from '@eco/shared';
import { categoryOfTopic, citizenCategory, type CitizenKind } from './citizen-categories';
import { returnsOf, COMEBACK_DAYS } from '@/lib/narrative/overview';

const TZ = 'America/Puerto_Rico';

/** Ventana máxima del lente, en días: trae una fila por publicación (y otra ventana igual para comparar). */
export const LENS_MAX_DAYS = 92;

/** Con menos publicaciones no se da neto: un 100 % sobre tres no dice nada. */
export const LENS_MIN_NET = 8;

export type VoiceType = 'propia' | 'institucion' | 'medio' | 'pagina' | 'persona';

// Tipos de página que Brandwatch reserva a PÁGINAS públicas (organizaciones,
// figuras, medios). Lo demás —comentarios de Facebook e Instagram, YouTube,
// Reddit, Bluesky, foros— lo escribe una cuenta personal salvo prueba en contra.
const PUBLIC_PAGE_TYPES = new Set(['facebook_public', 'instagram_public', 'linkedin']);

const INSTITUTION_RE = /departamento|municipio|gobierno|autoridad|senado|partido|fortaleza|alcald|legislatura|negociado|policia|acueductos|secretaria|comision|tribunal|universidad|asociacion|sindicato|federacion|camara de|junta de|juntade|oficina de|administracion de/;

const OTHER_OWN = new Set(Object.values(AGENCY_OWN_VOICES).flat());

/** Quién publica, para separar a las personas de las páginas. */
export function voiceTypeOf(args: {
  author: string | null; domain: string | null; pageType: string | null;
  agencySlug: string; agencyName: string | null;
}): VoiceType {
  const key = voiceKey(args.author, args.domain);
  if (isOwnVoice(key, args.agencySlug, args.agencyName)) return 'propia';
  const folded = foldText(args.author ?? '');
  // La cuenta de OTRA agencia tampoco es un medio ni una persona.
  if (POLITICS_VOICES.has(key) || OTHER_OWN.has(key) || INSTITUTION_RE.test(folded)) return 'institucion';
  if (key in VOICE_LABELS || isMediaMention(args.pageType, args.author)) return 'medio';
  if (PUBLIC_PAGE_TYPES.has((args.pageType ?? '').toLowerCase())) return 'pagina';
  return 'persona';
}

export interface LensRow {
  agencySlug: string;
  agencyName: string | null;
  /** id de recurso de la fuente; es lo que se usa para no contar dos veces. */
  resourceId: string;
  day: string;
  pageType: string | null;
  author: string | null;
  domain: string | null;
  sentiment: string | null;
  emotions: string[];
  topics: string[];
  municipalities: string[];
  interactions: number;
}

export interface LensCategory {
  key: string;
  name: string;
  kind: CitizenKind;
  /** Publicaciones en redes (una por recurso). */
  n: number;
  /** De ellas, las de personas. */
  people: number;
  interactions: number;
  positive: number;
  negative: number;
  /** Neto en puntos (−100 a 100); null con menos de LENS_MIN_NET publicaciones. */
  net: number | null;
  /** Lo mismo, solo entre personas. */
  peopleNet: number | null;
  emotion: { name: string; n: number } | null;
  /** Las tres emociones más frecuentes (la primera es `emotion`). */
  emotions: { name: string; n: number }[];
  /** Publicaciones por tipo de voz: la barra de «quién publica». */
  voices: Record<VoiceType, number>;
  /** Publicaciones por día, alineadas con `CitizenLens.days`. */
  daily: number[];
  /** Publicaciones negativas por día. */
  dailyNegative: number[];
  municipalities: { name: string; n: number }[];
  agencies: { slug: string; label: string; n: number }[];
  /** Publicaciones del periodo anterior; null si ese periodo no está cubierto entero. */
  prevN: number | null;
}

export interface LensComeback {
  agencySlug: string;
  agencyLabel: string;
  name: string;
  day: string;
  silenceDays: number;
  times: number;
}

export interface CitizenLens {
  startYmd: string;
  endYmd: string;
  /** Los días de la ventana, en orden: el eje de `daily` y `dailyNegative`. */
  days: string[];
  totals: {
    /** Publicaciones pertinentes en redes, una por recurso. */
    social: number;
    people: number;
    byVoice: Record<VoiceType, number>;
    interactions: number;
    /** Publicaciones que están en más de una agencia (contadas una vez). */
    shared: number;
  };
  categories: LensCategory[];
  comebacks: LensComeback[];
}

interface Slot {
  agencies: Map<string, number>;
  seen: Set<string>;
  n: number; people: number; interactions: number;
  pos: number; neg: number; peoplePos: number; peopleNeg: number;
  emotions: Map<string, number>;
  munis: Map<string, number>;
  voices: Record<VoiceType, number>;
  daily: Map<string, number>;
  dailyNeg: Map<string, number>;
}

const newSlot = (): Slot => ({
  agencies: new Map(), seen: new Set(), n: 0, people: 0, interactions: 0,
  pos: 0, neg: 0, peoplePos: 0, peopleNeg: 0, emotions: new Map(), munis: new Map(),
  voices: { propia: 0, institucion: 0, medio: 0, pagina: 0, persona: 0 }, daily: new Map(), dailyNeg: new Map(),
});

const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
const top = (m: Map<string, number>, k: number) =>
  [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, k).map(([name, n]) => ({ name, n }));
const netOf = (pos: number, neg: number, n: number) => (n >= LENS_MIN_NET ? Math.round(((pos - neg) / n) * 1000) / 10 : null);

/**
 * Arma el lente. `rows` trae la ventana actual y, si se quiere comparar, la
 * anterior; `prevCovered` dice si la anterior está cubierta entera por TODAS
 * las agencias (si no, no hay comparación: un periodo a medias infla el cambio).
 */
export function buildCitizenLens(input: {
  rows: LensRow[];
  startYmd: string; endYmd: string;
  prevStartYmd: string; prevEndYmd: string;
  prevCovered: boolean;
  comebacks?: LensComeback[];
}): CitizenLens {
  const { startYmd, endYmd, prevStartYmd, prevEndYmd } = input;
  const slots = new Map<string, Slot>();
  const prev = new Map<string, Set<string>>();
  const all = new Map<string, { voice: VoiceType; agencies: Set<string>; interactions: number }>();

  for (const r of input.rows) {
    const cats = new Set(r.topics.map((t) => categoryOfTopic(r.agencySlug, t)));
    if (cats.size === 0) continue;
    if (r.day >= prevStartYmd && r.day <= prevEndYmd) {
      for (const c of cats) {
        if (!prev.has(c)) prev.set(c, new Set());
        prev.get(c)!.add(r.resourceId);
      }
      continue;
    }
    if (r.day < startYmd || r.day > endYmd) continue;

    const voice = voiceTypeOf(r);
    const g = all.get(r.resourceId);
    if (g) g.agencies.add(r.agencySlug);
    else all.set(r.resourceId, { voice, agencies: new Set([r.agencySlug]), interactions: r.interactions });

    for (const c of cats) {
      if (!slots.has(c)) slots.set(c, newSlot());
      const s = slots.get(c)!;
      bump(s.agencies, r.agencySlug);
      // Lo que sigue se cuenta una vez por publicación, aunque esté en dos agencias.
      if (s.seen.has(r.resourceId)) continue;
      s.seen.add(r.resourceId);
      s.n += 1;
      s.interactions += r.interactions;
      const person = voice === 'persona';
      if (person) s.people += 1;
      s.voices[voice] += 1;
      bump(s.daily, r.day);
      if (r.sentiment === 'positivo') { s.pos += 1; if (person) s.peoplePos += 1; }
      if (r.sentiment === 'negativo') { s.neg += 1; bump(s.dailyNeg, r.day); if (person) s.peopleNeg += 1; }
      for (const e of r.emotions) bump(s.emotions, e);
      for (const m of r.municipalities) bump(s.munis, m);
    }
  }

  const days: string[] = [];
  for (let d = startYmd; d <= endYmd && days.length < LENS_MAX_DAYS + 1; d = addDaysYmd(d, 1)) days.push(d);

  const byVoice: Record<VoiceType, number> = { propia: 0, institucion: 0, medio: 0, pagina: 0, persona: 0 };
  let interactions = 0;
  let shared = 0;
  for (const g of all.values()) {
    byVoice[g.voice] += 1;
    interactions += g.interactions;
    if (g.agencies.size > 1) shared += 1;
  }

  const categories: LensCategory[] = [...slots.entries()].map(([key, s]) => {
    const meta = citizenCategory(key);
    return {
      key: meta.key, name: meta.name, kind: meta.kind,
      n: s.n, people: s.people, interactions: s.interactions,
      positive: s.pos, negative: s.neg,
      net: netOf(s.pos, s.neg, s.n),
      peopleNet: netOf(s.peoplePos, s.peopleNeg, s.people),
      emotion: top(s.emotions, 1)[0] ?? null,
      emotions: top(s.emotions, 3),
      voices: s.voices,
      daily: days.map((d) => s.daily.get(d) ?? 0),
      dailyNegative: days.map((d) => s.dailyNeg.get(d) ?? 0),
      municipalities: top(s.munis, 3),
      agencies: [...s.agencies.entries()].sort((a, b) => b[1] - a[1])
        .map(([slug, n]) => ({ slug, label: AGENCY_SHORT_LABEL[slug] ?? slug.toUpperCase(), n })),
      prevN: input.prevCovered ? (prev.get(key)?.size ?? 0) : null,
    };
  }).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));

  return {
    startYmd, endYmd, days,
    totals: { social: all.size, people: byVoice.persona, byVoice, interactions, shared },
    categories,
    comebacks: input.comebacks ?? [],
  };
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

interface Queryable { query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> }

// Redes: todo lo que no es nota de prensa ni blog. El día es el de Puerto Rico,
// como en las tejas del gabinete (`loadAggregatesForWindow`).
const rowsSql = (opts?: UniverseOptions) => `/* lente-ciudadano */
SELECT m.bw_resource_id AS rid, m.id,
       to_char((m.published_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day,
       m.page_type, COALESCE(m.author_fullname, m.author) AS author, m.domain,
       COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
       m.nlp_emotions AS emotions,
       (COALESCE(m.likes, 0) + COALESCE(m.comments, 0) + COALESCE(m.shares, 0))::int AS inter,
       ARRAY(SELECT t.slug FROM mention_topics mt JOIN topics t ON t.id = mt.topic_id
              WHERE mt.mention_id = m.id) AS topics,
       ARRAY(SELECT mu.name FROM mention_municipalities mm JOIN municipalities mu ON mu.id = mm.municipality_id
              WHERE mm.mention_id = m.id) AS munis
  FROM mentions m
 WHERE m.agency_id = $1
   ${universeFilterSql(opts, 'm.')}
   AND COALESCE(m.page_type, '') NOT IN ('news', 'blog')
   AND (m.published_at AT TIME ZONE '${TZ}')::date >= $2::date
   AND (m.published_at AT TIME ZONE '${TZ}')::date <= $3::date`;

const FIRST_DAY_SQL = `/* lente-ciudadano */
SELECT to_char((MIN(published_at) AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS day
  FROM mentions WHERE agency_id = $1`;

// Narrativas con alguna mención en los últimos COMEBACK_DAYS, con TODOS los
// días de sus menciones: el regreso se mide sobre la vida entera (`returnsOf`).
const comebackSql = (opts?: UniverseOptions) => `/* lente-ciudadano */
WITH touch AS (
  SELECT DISTINCT nm.narrative_id
    FROM narrative_mentions nm
    JOIN narratives n ON n.id = nm.narrative_id
    JOIN mentions m ON m.id = nm.mention_id
   WHERE n.agency_id = $1 AND n.merged_into_id IS NULL AND m.agency_id = $1
     AND nm.is_primary = true
     ${universeFilterSql(opts, 'm.')}
     AND (m.published_at AT TIME ZONE '${TZ}')::date >= $2::date
)
SELECT n.id, n.name,
       ARRAY(SELECT to_char((m.published_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD')
               FROM narrative_mentions nm JOIN mentions m ON m.id = nm.mention_id
              WHERE nm.narrative_id = n.id AND nm.is_primary = true AND m.agency_id = $1
                ${universeFilterSql(opts, 'm.')}
                AND (m.published_at AT TIME ZONE '${TZ}')::date <= $3::date
              ORDER BY 1) AS days
  FROM touch t JOIN narratives n ON n.id = t.narrative_id`;

interface DbRow {
  rid: string | null; id: string; day: string; page_type: string | null; author: string | null;
  domain: string | null; sentiment: string | null; emotions: unknown; inter: number;
  topics: string[] | null; munis: string[] | null;
}

export interface LensAgency { id: string; slug: string; name: string | null }

export async function loadCitizenLens(
  pool: Queryable,
  agencies: LensAgency[],
  window: { startYmd: string; endYmd: string; prevStartYmd: string; prevEndYmd: string },
  optsFor: (slug: string) => UniverseOptions,
  todayYmd: string,
): Promise<CitizenLens> {
  const rows: LensRow[] = [];
  const comebacks: LensComeback[] = [];
  let prevCovered = true;
  const comebackFrom = addDaysYmd(todayYmd, -(COMEBACK_DAYS - 1));

  await Promise.all(agencies.map(async (a) => {
    const opts = optsFor(a.slug);
    const [res, first, back] = await Promise.all([
      pool.query<DbRow>(rowsSql(opts), [a.id, window.prevStartYmd, window.endYmd]),
      pool.query<{ day: string | null }>(FIRST_DAY_SQL, [a.id]),
      pool.query<{ id: string; name: string | null; days: string[] | null }>(comebackSql(opts), [a.id, comebackFrom, todayYmd]),
    ]);
    const firstDay = first.rows[0]?.day ?? null;
    if (!firstDay || firstDay > window.prevStartYmd) prevCovered = false;
    for (const r of res.rows) {
      rows.push({
        agencySlug: a.slug, agencyName: a.name,
        resourceId: r.rid ?? r.id, day: r.day, pageType: r.page_type, author: r.author, domain: r.domain,
        sentiment: r.sentiment,
        emotions: Array.isArray(r.emotions) ? (r.emotions as unknown[]).filter((e): e is string => typeof e === 'string') : [],
        topics: r.topics ?? [], municipalities: r.munis ?? [], interactions: Number(r.inter) || 0,
      });
    }
    for (const n of back.rows) {
      const rets = returnsOf(n.days ?? []);
      const last = rets[rets.length - 1];
      if (!last || last.day < comebackFrom || !n.name) continue;
      comebacks.push({
        agencySlug: a.slug, agencyLabel: AGENCY_SHORT_LABEL[a.slug] ?? a.slug.toUpperCase(),
        name: n.name, day: last.day, silenceDays: last.silenceDays, times: rets.length,
      });
    }
  }));

  comebacks.sort((x, y) => y.day.localeCompare(x.day) || x.name.localeCompare(y.name));
  return buildCitizenLens({ rows, ...window, prevCovered, comebacks: comebacks.slice(0, 12) });
}
