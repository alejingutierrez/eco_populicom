/**
 * Test de contrato de datos — guardia permanente de la auditoría de
 * consistencia 2026-08 (docs/auditoria-consistencia-datos-2026-08.md).
 *
 * El producto tiene UN contrato de datos:
 *   - Ventana: resolveWindow (cerrada AST terminando ayer; from/to gana).
 *   - Universo de CONTEOS: menciones pertinentes (is_duplicate = false y
 *     nlp_pertinence <> 'baja'), en TZ America/Puerto_Rico. Desde WP-9a
 *     (nov-2026) cada ruta toma el universo de @eco/shared (`universeFilterSql`
 *     / `pertinentUniverseSql`) según `UNIVERSE_STRICT_AGENCIES`: vacía = este
 *     histórico, para la agencia listada = alta/media (spec interpretación v1,
 *     sección 8). La prueba `universe-routes.test.ts` demuestra ambas cosas.
 *   - Tópico "principal": top-confidence con tie-break
 *     `confidence DESC NULLS LAST, topic_id ASC`.
 *
 * Tres capas de defensa:
 *   1. Comportamiento puro (resolveWindow).
 *   2. SQL del agregador compartido (buildSentimentReport) vía cliente mock.
 *   3. TRIPWIRE por archivo: conteo de predicados de universo en cada
 *      endpoint que consulta `mentions`. Si añades/quitas una query, este
 *      test FALLA a propósito: actualiza el manifest DESPUÉS de verificar
 *      que la query nueva aplica el universo canónico (o documenta por qué
 *      no debe aplicarlo, como admin/diagnostics).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveWindow, PERIOD_DAYS, buildSentimentReport } from '@eco/shared';
import type { PgClientLike } from '@eco/shared';

const REPO = path.resolve(__dirname, '../../../..');
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const count = (s: string, needle: string) => s.split(needle).length - 1;

const UI_PERIOD_TOKENS = ['HOY', '1D', '5D', '7D', '30D', '3M', '6M', '1A', 'Max'];
const PERT_SQL = 'nlp_pertinence IS NULL OR';
const TIE_BREAK = 'ORDER BY confidence DESC NULLS LAST, topic_id ASC';

describe('resolveWindow — ventana canónica', () => {
  // 2026-08-10T18:00Z = 14:00 AST → "hoy AST" = 2026-08-10, ayer = 08-09.
  const now = new Date('2026-08-10T18:00:00Z');

  test('preset 7D = 7 días terminando HOY (parcial) en AST', () => {
    expect(resolveWindow({ period: '7D', now })).toMatchObject({
      startYmd: '2026-08-04',
      endYmd: '2026-08-10',
      prevStartYmd: '2026-07-28',
      prevEndYmd: '2026-08-03',
      custom: false,
      days: 7,
    });
  });

  test('cruce de medianoche AST (04:00Z): la ventana salta de día', () => {
    // 03:59Z = 23:59 AST del 08-09 → hoy AST = 08-09.
    expect(resolveWindow({ period: 'HOY', now: new Date('2026-08-10T03:59:00Z') })!.endYmd).toBe('2026-08-09');
    // 04:00Z = 00:00 AST del 08-10 → hoy AST = 08-10.
    expect(resolveWindow({ period: 'HOY', now: new Date('2026-08-10T04:00:00Z') })!.endYmd).toBe('2026-08-10');
  });

  test('«Ayer» (1D) es el último día CERRADO; HOY es el día en curso', () => {
    // DF 29-oct: tras #154 «Ayer» mostraba hoy a medio día (19 menciones →
    // «datos insuficientes»).
    expect(resolveWindow({ period: '1D', now })).toMatchObject({
      startYmd: '2026-08-09', endYmd: '2026-08-09', prevStartYmd: '2026-08-08', prevEndYmd: '2026-08-08', days: 1,
    });
    expect(resolveWindow({ period: 'HOY', now })).toMatchObject({
      startYmd: '2026-08-10', endYmd: '2026-08-10', prevStartYmd: '2026-08-09', prevEndYmd: '2026-08-09', days: 1,
    });
  });

  test('from/to gana sobre period y deriva la ventana previa de igual duración', () => {
    expect(resolveWindow({ period: '7D', from: '2026-07-01', to: '2026-07-10', now })).toMatchObject({
      startYmd: '2026-07-01',
      endYmd: '2026-07-10',
      prevStartYmd: '2026-06-21',
      prevEndYmd: '2026-06-30',
      custom: true,
      days: 10,
    });
  });

  test('from/to inválidos caen al preset; period desconocido → null (nunca default silencioso)', () => {
    expect(resolveWindow({ period: '7D', from: 'nope', to: '2026-07-10', now })!.custom).toBe(false);
    expect(resolveWindow({ period: '7D', from: '2026-07-11', to: '2026-07-10', now })!.custom).toBe(false);
    expect(resolveWindow({ period: 'YOLO', now })).toBeNull();
    expect(resolveWindow({ now })).toBeNull();
  });

  test('el mapa canónico cubre todos los chips del header', () => {
    for (const t of UI_PERIOD_TOKENS) {
      expect(PERIOD_DAYS[t]).toBeGreaterThan(0);
    }
  });
});

describe('buildSentimentReport — universo canónico en el SQL compartido', () => {
  function mockClient(captured: string[]): PgClientLike {
    return {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      query: async (sqlText: string): Promise<{ rows: any[] }> => {
        captured.push(sqlText);
        return { rows: [] };
      },
    };
  }

  test('las 4 queries filtran duplicados + pertinencia + fechas AST; tópicos con tie-break canónico', async () => {
    const captured: string[] = [];
    const report = await buildSentimentReport(
      mockClient(captured), 'agency-1', '2026-08-03', '2026-08-09', '2026-07-27', '2026-08-02',
    );
    expect(captured).toHaveLength(4); // totals cur + totals prev + daily + topics
    for (const q of captured) {
      expect(q).toContain('is_duplicate = false');
      expect(q).toContain(PERT_SQL);
      expect(q).toContain("AT TIME ZONE 'America/Puerto_Rico'");
    }
    const topicsQ = captured.find((q) => q.includes('mention_topics'));
    expect(topicsQ).toBeDefined();
    expect(topicsQ).toContain(TIE_BREAK);
    // Identidades del payload.
    expect(report.totals.total).toBe(report.totals.negative + report.totals.neutral + report.totals.positive);
    expect(report.prevTotals.total).toBe(report.prevTotals.negative + report.prevTotals.neutral + report.prevTotals.positive);
    // Serie diaria pre-rellenada: un punto por día calendario de la ventana.
    expect(report.dailySeries).toHaveLength(7);
    expect(report.dailySeries[0].date).toBe('2026-08-03');
    expect(report.dailySeries[6].date).toBe('2026-08-09');
  });

  test('includeLowPertinence=true quita SOLO el filtro de pertinencia (escape hatch)', async () => {
    const captured: string[] = [];
    await buildSentimentReport(
      mockClient(captured), 'agency-1', '2026-08-03', '2026-08-09', '2026-07-27', '2026-08-02',
      { includeLowPertinence: true },
    );
    for (const q of captured) {
      expect(q).toContain('is_duplicate = false');
      expect(q).not.toContain(PERT_SQL);
    }
  });
});

describe('tripwire — predicados de universo por endpoint', () => {
  // Conteos ESPERADOS de los predicados de universo en cada archivo que
  // consulta `mentions`. Si este test falla tras tocar un endpoint:
  //   1. ¿Tu query nueva cuenta menciones? → debe llevar is_duplicate=false
  //      Y el filtro de pertinencia (o el includeLow condicional).
  //   2. Verificado eso, actualiza el manifest con los conteos nuevos.
  // Nota: los conteos incluyen menciones en comentarios (p. ej. eco-data
  // tiene 9 "is_duplicate = false": 8 queries + 1 comentario).
  const MANIFEST: Array<{ file: string; rawDup: number; rawPert: number; drzDup: number; drzPert: number }> = [
    // +2 queries (sep-2026): ventana previa por tópico y voz principal del
    // ranking de Tópicos, ambas sobre el universo pertinente.
    // +1 (oct-2026): «Sentimiento por región» cuenta menciones distintas en su
    // propia query (antes sumaba los pares mención×municipio del mapa).
    // WP-9a (nov-2026): las 10 consultas crudas ya no escriben el predicado: lo
    // arma `universeFilterSql(uopts, 'm.')` (ver tripwire «universo por bandera»).
    // Quedan el literal del comentario y el baseWhere de Drizzle (histórico +
    // rama estricta de strictUniverseCond).
    { file: 'apps/web/src/app/api/eco-data/route.ts', rawDup: 1, rawPert: 0, drzDup: 1, drzPert: 3 },
    // rawPert 1 (oct-2026): «Menciones parecidas» (similar_to) excluye pertinencia baja.
    // Refactor (oct-2026): el feed y «parecidas» viven en lib/mentions/query.ts
    // (queryMentions); la ruta solo resuelve la agencia y llama. Mismos conteos.
    { file: 'apps/web/src/app/api/eco-mentions/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // WP-9a: el feed suma la rama del universo ESTRICTO (universe.ts) y el total
    // del universo para el toggle «incluir pertinencia baja» (+1 drzPert).
    { file: 'apps/web/src/lib/mentions/query.ts', rawDup: 2, rawPert: 1, drzDup: 1, drzPert: 2 },
    { file: 'apps/web/src/app/api/eco-geo/route.ts', rawDup: 0, rawPert: 0, drzDup: 1, drzPert: 1 },
    // Oct-2026: total, subtópicos, municipios y muestras salen de UN CTE que
    // elige el tópico primario (antes 4 queries multi-tópico).
    { file: 'apps/web/src/app/api/eco-topic-description/route.ts', rawDup: 1, rawPert: 1, drzDup: 0, drzPert: 0 },
    // Frescura de los textos IA cacheados (oct-2026): menciones de la ventana
    // que llegaron después de generar el texto, sobre el universo pertinente.
    { file: 'apps/web/src/lib/ai-cache-freshness.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Vista ejecutiva (oct-2026): conteo de la ventana previa por tópico para
    // el delta de las olas del Radar (antes volumeDelta: 0 fijo).
    // WP-9a: el predicado lo arma universeFilterSql con el universo de CADA agencia.
    { file: 'apps/web/src/app/api/exec-overview/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    { file: 'apps/web/src/app/api/ai/metric-insight/route.ts', rawDup: 1, rawPert: 1, drzDup: 0, drzPert: 0 },
    // Resumen ejecutivo por periodo (ago-2026): 4 queries de contexto para el
    // prompt — muestras, municipios, autores y crecimiento por tópico. Todas
    // sobre el universo pertinente, igual que el resto del producto.
    { file: 'apps/web/src/app/api/eco-executive-summary/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Nube de palabras: un solo `baseConds` compartido por el scope y por la
    // referencia, así que los predicados aparecen una vez. El SQL vive en
    // lib/terms/query.ts (queryTerms); la ruta solo llama.
    { file: 'apps/web/src/app/api/eco-terms/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    { file: 'apps/web/src/lib/terms/query.ts', rawDup: 1, rawPert: 1, drzDup: 0, drzPert: 0 },
    // Scorecard (oct-2026; las consultas viven en lib/scorecard/payload.ts y la
    // ruta solo las llama): los agregados diarios de los ÍNDICES, «Quién habló»
    // y las voces previas, todo sobre el universo pertinente (V5: un solo
    // universo para índices y conteos, como loadAggregatesForWindow).
    // WP-9a: las 3 consultas toman universeFilterSql(opts) (ver tripwire «universo por bandera»).
    { file: 'apps/web/src/lib/scorecard/payload.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Menciones (oct-2026): filas del periodo, parejas de la misma historia
    // (embeddings), conteo de la ventana previa y términos (actual + previa);
    // un solo predicado BASE compartido, el mismo universo del feed.
    // WP-9a: el predicado BASE sale de universeFilterSql(opts).
    { file: 'apps/web/src/lib/mentions/payload.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Sentimiento (oct-2026): quién movió el NSS (por dónde se dijo) y las
    // emociones de 12 semanas, con el universo y los días de loadAggregatesForWindow;
    // un solo predicado BASE compartido.
    // WP-9a: el predicado BASE sale de universeFilterSql(opts).
    { file: 'apps/web/src/lib/sentiment/payload.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Geografía (oct-2026): conteos por municipio y día (periodo, lo usual y 12
    // semanas) y la cobertura del periodo, con el universo y los filtros de
    // /api/eco-geo; un solo predicado compartido (basePredicate).
    { file: 'apps/web/src/lib/geo/payload.ts', rawDup: 1, rawPert: 1, drzDup: 0, drzPert: 0 },
    // Índices compartidos (V5): el agregado de ventana de @eco/shared/metrics,
    // que usan el dashboard, los correos y los reportes. Desde WP-4 (nov-2026)
    // el predicado ya no está escrito aquí: lo arma `universeFilterSql(opts)`
    // de universe.ts (ver el tripwire «filtro de universo de @eco/shared»), así
    // que los literales de este archivo son 0.
    { file: 'packages/shared/src/metrics.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // Página Narrativas (oct-2026): la serie, el tablero, el mapa y la
    // propagación cuentan sobre el universo pertinente (antes las rutas de
    // narrativas no filtraban pertinencia). overview: el CTE que elige las
    // narrativas del mapa + sus filas de toda la vida + la fila de contexto
    // («todas las menciones» por día); propagation: las filas de una narrativa.
    // Refactor (oct-2026): el SQL de overview vive en lib/narrative/compute.ts
    // y el de propagación en lib/narrative/propagation-query.ts; las rutas solo
    // llaman y cachean. Mismos conteos, otros archivos.
    { file: 'apps/web/src/app/api/narrative/overview/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // WP-9a: las 3 consultas toman universeFilterSql(opts).
    { file: 'apps/web/src/lib/narrative/compute.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    { file: 'apps/web/src/app/api/narrative/[id]/propagation/route.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
    // WP-9a: toma universeFilterSql(opts).
    { file: 'apps/web/src/lib/narrative/propagation-query.ts', rawDup: 0, rawPert: 0, drzDup: 0, drzPert: 0 },
  ];

  test.each(MANIFEST)('$file mantiene sus predicados de universo', ({ file, rawDup, rawPert, drzDup, drzPert }) => {
    const src = read(file);
    expect({
      rawDup: count(src, 'is_duplicate = false'),
      rawPert: count(src, PERT_SQL),
      drzDup: count(src, 'isDuplicate, false'),
      drzPert: count(src, 'nlpPertinence} IS NULL'),
    }).toEqual({ rawDup, rawPert, drzDup, drzPert });
  });

  // WP-9a (nov-2026): los archivos que antes escribían el predicado a mano ahora
  // lo piden a @eco/shared con las opciones del universo de la agencia
  // (`UNIVERSE_STRICT_AGENCIES`). Este manifiesto cuenta cuántas veces lo hace
  // cada archivo: una consulta nueva sobre `mentions` que escriba su propio
  // predicado rompe el conteo de arriba; una que lo pida a universe.ts rompe
  // este. Cualquiera de los dos obliga a revisar que la consulta siga el universo.
  // El comportamiento (SQL idéntico con la bandera vacía; estricto con ella)
  // lo prueba `universe-routes.test.ts` con un cliente espía.
  const UNIVERSE_BUILDERS: Array<{ file: string; needle: string; expected: number }> = [
    // 5 consultas crudas (`${uni}`) + 5 de Drizzle (`${sql.raw(uni)}`); baseWhere usa strictUniverseCond.
    // MET-04: el conteo de TOPICS salió a `loadTopicCounts` (@eco/shared), que arma su propio filtro.
    { file: 'apps/web/src/app/api/eco-data/route.ts', needle: '${uni}', expected: 3 },
    { file: 'apps/web/src/app/api/eco-data/route.ts', needle: '${sql.raw(uni)}', expected: 5 },
    { file: 'apps/web/src/app/api/eco-data/route.ts', needle: "universeFilterSql(uopts, 'm.')", expected: 1 },
    { file: 'apps/web/src/app/api/exec-overview/route.ts', needle: 'universeFilterSql(universeOptsForSlug', expected: 1 },
    { file: 'apps/web/src/lib/scorecard/payload.ts', needle: 'universeFilterSql(opts', expected: 3 },
    { file: 'apps/web/src/lib/mentions/payload.ts', needle: 'universeFilterSql(opts', expected: 1 },
    { file: 'apps/web/src/lib/sentiment/payload.ts', needle: 'universeFilterSql(opts', expected: 1 },
    { file: 'apps/web/src/lib/narrative/compute.ts', needle: 'universeFilterSql(opts', expected: 3 },
    { file: 'apps/web/src/lib/narrative/propagation-query.ts', needle: 'universeFilterSql(opts', expected: 1 },
    // Rutas con Drizzle: la rama estricta sale de strictUniverseCond (universe-config.ts).
    { file: 'apps/web/src/app/api/eco-geo/route.ts', needle: 'strictUniverseCond(', expected: 1 },
    // Dic-2026 (auditoría 30 contra 90 días): el resumen ejecutivo y la frescura
    // del caché llevaban el universo histórico escrito a mano y no leían la bandera.
    { file: 'apps/web/src/app/api/eco-executive-summary/route.ts', needle: "universeFilterSql(uopts, 'm.')", expected: 4 },
    { file: 'apps/web/src/app/api/eco-executive-summary/route.ts', needle: 'prevStartYmd, prevEndYmd, uopts)', expected: 1 },
    { file: 'apps/web/src/app/api/eco-executive-summary/route.ts', needle: 'startYmd, endYmd, uopts)', expected: 1 },
    { file: 'apps/web/src/lib/ai-cache-freshness.ts', needle: "universeFilterSql(opts.universe, 'm.')", expected: 1 },
    // Detalle de narrativas: solo suman el fragmento estricto (hoy no filtran pertinencia).
    { file: 'apps/web/src/app/api/narrative/route.ts', needle: '${pertSql}', expected: 2 },
    { file: 'apps/web/src/app/api/narrative/[id]/route.ts', needle: '${pertSql}', expected: 5 },
    { file: 'apps/web/src/app/api/narrative/[id]/day/route.ts', needle: '${pertSql}', expected: 1 },
  ];
  test.each(UNIVERSE_BUILDERS)('universo por bandera: $file pide el predicado a universe.ts ($needle × $expected)', ({ file, needle, expected }) => {
    expect(count(read(file), needle)).toBe(expected);
  });

  test('universo por bandera: toda ruta de datos resuelve el universo de la agencia', () => {
    // Las rutas que consultan `mentions` (directo o por lib/) deben leer la
    // bandera: si una ruta nueva no lo hace, sus cifras divergen de las demás
    // cuando se active el universo estricto.
    const ROUTES = [
      'eco-data', 'overview', 'eco-mentions', 'mentions/analysis', 'sentiment/analysis', 'scorecard',
      'geo/analysis', 'eco-geo', 'eco-terms', 'narrative/overview', 'narrative/[id]/propagation',
    ];
    const missing = ROUTES.filter((r) => {
      const f = `apps/web/src/app/api/${r}/route.ts`;
      const src = read(f);
      // eco-mentions delega en queryMentions, que lee la bandera.
      if (r === 'eco-mentions') return !read('apps/web/src/lib/mentions/query.ts').includes('universeOptsForAgencyId');
      return !src.includes('universeOptsForAgencyId');
    });
    expect({ missing }).toEqual({ missing: [] });
    expect(read('apps/web/src/app/api/exec-overview/route.ts')).toContain('universeOptsForSlug');
  });

  test('overview no tiene SQL propio sobre mentions (solo el agregador compartido)', () => {
    // exec-overview salió de esta regla en oct-2026: el delta de las olas y el
    // estado de los datos (sin datos / en pausa) necesitan su propia consulta;
    // su conteo está en el manifest de arriba.
    for (const file of ['apps/web/src/app/api/overview/route.ts', 'apps/web/src/app/api/exec-overview/route.ts']) {
      expect(read(file)).toContain('buildSentimentReport');
    }
    expect(read('apps/web/src/app/api/overview/route.ts')).not.toContain('FROM mentions');
  });

  // 5 queries desde ago-2026: las 4 originales (totals actual, totals previa,
  // serie diaria, tabla de tópicos) + `loadHourlySeries`, la serie HORARIA que
  // el Overview usa cuando la ventana es de un solo día (chip 1D). Comparte el
  // MISMO pertinentSql y los MISMOS bordes AST que la serie diaria, así que la
  // suma de las 24 horas cuadra con el total del termómetro.
  // Desde WP-4 (nov-2026) cada query toma el filtro de `universeFilterSql(opts)`
  // (universe.ts), la ÚNICA fuente del predicado: si alguien vuelve a escribir
  // a mano `is_duplicate = false` o el filtro de pertinencia en una de las 5
  // queries, este test falla.
  test('sentiment-report compartido: un universeFilterSql por query (6) y tie-break canónico', () => {
    const src = read('packages/shared/src/aggregations/sentiment-report.ts');
    // 6 desde MET-04: «Otros tópicos» cuenta menciones distintas en su propia consulta.
    expect(count(src, 'universeFilterSql(opts')).toBe(6);
    expect(count(src, PERT_SQL)).toBe(0);
    expect(count(src, '\n        AND is_duplicate = false')).toBe(0);
    expect(src).toContain('confidence DESC NULLS LAST, topic_id ASC');
  });

  test('filtro de universo de @eco/shared: un solo lugar arma el predicado (universe.ts)', () => {
    const universe = read('packages/shared/src/universe.ts');
    // Universo histórico (default, bandera apagada) y universo estricto v1 (P1).
    expect(count(universe, PERT_SQL)).toBe(1);
    expect(universe).toContain("nlp_pertinence IN (");
    // metrics.ts y los agregados no reescriben el predicado.
    const metrics = read('packages/shared/src/metrics.ts');
    expect(count(metrics, 'universeFilterSql(opts)')).toBe(1);
    expect(count(metrics, PERT_SQL)).toBe(0);
    expect(count(metrics, 'is_duplicate = false')).toBe(0);
  });
});

/**
 * El matcher del middleware es un ALLOWLIST explícito: una ruta de API que no
 * esté listada queda accesible SIN sesión. Y eso no falla de forma visible,
 * porque `resolveAgencyId` sin sesión cae a una rama "public/seed" que acepta
 * `?agency=<slug>` — así que el endpoint responde con datos de la agencia que
 * le pidan en vez de 401.
 *
 * Pasó de verdad: `/api/eco-executive-summary` se desplegó a producción fuera
 * del matcher (ago-2026). Este test enumera los directorios de rutas y exige
 * que cada uno esté cubierto, o listado como público a propósito.
 */
describe('tripwire — toda ruta /api/* está en el matcher del middleware (o es pública a propósito)', () => {
  // Rutas que DEBEN ser alcanzables sin sesión, con su razón.
  const INTENTIONALLY_PUBLIC = new Set([
    'auth',   // login / refresh / me: son el mecanismo de sesión
    'health', // healthcheck del ALB y del contenedor
  ]);

  // Rutas fuera del matcher que se gatean DENTRO del handler. Verificado contra
  // prod sin sesión: /api/admin/* → 403, /api/reports/* → 401. Se exige abajo
  // que el gate siga existiendo en el código, para que quitarlo no las deje
  // abiertas en silencio.
  //
  // `admin` NO usa sesión Cognito a propósito: lo invoca EventBridge, así que
  // gatea por el secreto compartido `x-eco-cron-secret` (fail-closed si no está
  // configurado). Por eso su lista de gates válidos es distinta.
  const SESSION_GATES = ['requireCapability', 'requireRole', 'requireAdmin', 'requireAuth'];
  const GATED_IN_ROUTE: Record<string, string[]> = {
    admin: ['x-eco-cron-secret', ...SESSION_GATES],
    reports: SESSION_GATES,
  };

  // El middleware tiene DOS listas y las dos hacen falta:
  //   - `config.matcher`  → qué requests INVOCAN el middleware.
  //   - `PROTECTED_PATHS` → cuáles EXIGEN sesión (regex, vía isProtected()).
  // Estar solo en el matcher NO protege: el middleware corre, isProtected()
  // devuelve false y la request pasa de largo. Este test comprueba AMBAS, que
  // es justo lo que la primera versión no hacía — de ahí que /api/eco-terms
  // siguiera abierto en prod después de #98.
  const groupsUnderApi = () => {
    const apiDir = path.join(REPO, 'apps/web/src/app/api');
    return fs
      .readdirSync(apiDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((g) => !INTENTIONALLY_PUBLIC.has(g) && !(g in GATED_IN_ROUTE));
  };

  test('ningún endpoint nuevo queda fuera del matcher', () => {
    const mw = read('apps/web/src/middleware.ts');
    const missing = groupsUnderApi().filter((g) => !mw.includes(`'/api/${g}/:path*'`));
    expect({ missing }).toEqual({ missing: [] });
  });

  test('ningún endpoint nuevo queda fuera de PROTECTED_PATHS (el que de verdad exige sesión)', () => {
    const mw = read('apps/web/src/middleware.ts');
    // Sólo el bloque de PROTECTED_PATHS, para no dar por buena una coincidencia
    // que en realidad está en config.matcher.
    const block = mw.slice(
      mw.indexOf('const PROTECTED_PATHS'),
      mw.indexOf('function isProtected'),
    );
    expect(block.length).toBeGreaterThan(0);
    const missing = groupsUnderApi().filter(
      (g) => !block.includes(`/^\\/api\\/${g}(\\/.*)?$/`),
    );
    expect({ missing }).toEqual({ missing: [] });
  });

  test('las rutas gateadas en el handler conservan su gate', () => {
    // Recorre cada route.ts del grupo y exige al menos un gate por archivo.
    for (const [group, gates] of Object.entries(GATED_IN_ROUTE)) {
      const dir = path.join(REPO, 'apps/web/src/app/api', group);
      const files: string[] = [];
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (e.name === 'route.ts') files.push(p);
        }
      };
      walk(dir);
      expect(files.length).toBeGreaterThan(0);
      const ungated = files
        .filter((f) => !gates.some((g) => fs.readFileSync(f, 'utf8').includes(g)))
        .map((f) => path.relative(REPO, f));
      expect({ group, ungated }).toEqual({ group, ungated: [] });
    }
  });

  test('toda ruta de pantalla del SPA tiene su reescritura (recargar no da 404)', () => {
    // Pasó con /exec/tabla, /exec/sala y /exec/radar: estaban en el mapa de
    // rutas del SPA y en el middleware, pero no en next.config.ts, así que
    // recargar o abrir un enlace directo daba 404.
    const app = read('apps/web/public/eco-prototype/app.js');
    const cfg = read('apps/web/next.config.ts');
    const sources = [...cfg.matchAll(/source: '([^']+)'/g)].map((m) => m[1]);
    const covered = (p: string) => sources.some((s) =>
      s === p || (s.endsWith('/:path*') && p.startsWith(s.slice(0, -'/:path*'.length) + '/')));
    const spaPaths = [...app.matchAll(/^\s*'(\/[a-z][a-z/-]*)':\s*'[a-z-]+',/gm)].map((m) => m[1]);
    expect(spaPaths).toEqual(expect.arrayContaining(['/overview', '/exec/sala']));
    expect({ sinReescritura: spaPaths.filter((p) => !covered(p)) }).toEqual({ sinReescritura: [] });
  });

  test('la vista de gabinete corta por página y por alcance en el servidor', () => {
    const route = read('apps/web/src/app/api/exec-overview/route.ts');
    expect(route).toContain("requirePageAccess('exec')");
    expect(route).toContain('resolveExecScope()');
    // La maqueta estática no se sirve sin sesión.
    const mw = read('apps/web/src/middleware.ts');
    expect(mw).toContain('exec-mockups');
    expect(mw).toContain("'/exec-mockups/:path*'");
  });

  test('los endpoints sin segmentos hijos también se listan en su forma desnuda', () => {
    // `/api/foo/:path*` no cubre `/api/foo` de forma fiable; los endpoints que
    // se consumen en su raíz necesitan AMBAS entradas.
    const mw = read('apps/web/src/middleware.ts');
    for (const bare of ['exec-overview', 'eco-executive-summary', 'scorecard']) {
      expect(mw).toContain(`'/api/${bare}'`);
    }
  });
});

/**
 * Un parámetro de bind tiene UN tipo para toda la sentencia. Construir un
 * intervalo con `(${p} || ' days')::interval` lo fija como `text`; si el mismo
 * parámetro se usa además en aritmética (`${p} + ${otro}`), Postgres busca
 * `text + unknown` y falla en RUNTIME — el typecheck no ve nada.
 *
 * Pasó en /api/eco-terms: 500 en producción desde que se mergeó #91, con la
 * nube de palabras vacía. Se arregla con `${p}::int * INTERVAL '1 day'`.
 */
describe('tripwire — intervalos SQL desde parámetros', () => {
  const ROUTES_DIR = path.join(REPO, 'apps/web/src/app/api');

  const allRouteFiles = (): string[] => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name === 'route.ts') out.push(p);
      }
    };
    walk(ROUTES_DIR);
    return out;
  };

  // Se quitan comentarios antes de buscar: documentar el patrón malo (como hace
  // el propio eco-terms para explicar por qué ya no lo usa) no puede romper el
  // build. Sin esto el test se dispara con su propia explicación.
  const stripComments = (s: string) =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  test("ninguna ruta arma un intervalo concatenando un parámetro con ' days'", () => {
    // Coincide con `|| ' days')::interval` y variantes de espaciado. La forma
    // correcta es `<param>::int * INTERVAL '1 day'`.
    const BAD = /\|\|\s*'\s*days?\s*'\s*\)\s*::\s*interval/i;
    const offenders = allRouteFiles()
      .filter((f) => BAD.test(stripComments(fs.readFileSync(f, 'utf8'))))
      .map((f) => path.relative(REPO, f));
    expect({ offenders }).toEqual({ offenders: [] });
  });
});

describe('tripwire — tokens de período del SPA vs mapa canónico', () => {
  test('ECO_PERIOD_DAYS (shell.js) es idéntico al PERIOD_DAYS de @eco/shared', () => {
    const shell = read('apps/web/public/eco-prototype/shell.js');
    const m = shell.match(/const ECO_PERIOD_DAYS = \{([\s\S]*?)\};/);
    expect(m).toBeTruthy();
    const entries: Record<string, number> = {};
    for (const [, k, v] of m![1].matchAll(/'([^']+)':\s*(\d+)/g)) entries[k] = Number(v);
    expect(entries).toEqual(PERIOD_DAYS);
  });

  test('ninguna ruta del servidor declara su propia copia de PERIOD_DAYS', () => {
    // Dic-2026: quedaban cuatro (eco-data, eco-geo, eco-topic-description y
    // exec-overview). Coincidían en 30D y 3M pero no entre sí: a dos les
    // faltaba '2M' y dos traían '24h/7d/30d/90d'. El mapa es el de @eco/shared.
    const DECL = /\b(?:const|let|var)\s+PERIOD_DAYS\b/;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && DECL.test(fs.readFileSync(f, 'utf8'))) offenders.push(path.relative(REPO, f));
      }
    };
    walk(path.join(REPO, 'apps/web/src/app/api'));
    expect({ offenders }).toEqual({ offenders: [] });
  });

  test('todos los períodos del header (shell.js PERIOD_OPTIONS) existen en el mapa canónico', () => {
    const shell = read('apps/web/public/eco-prototype/shell.js');
    const m = shell.match(/const PERIOD_OPTIONS = \[([\s\S]*?)\];/);
    expect(m).toBeTruthy();
    const tokens = [...m![1].matchAll(/\['([^']+)',/g)].map((x) => x[1]);
    expect(tokens.length).toBeGreaterThan(0);
    for (const t of tokens) expect(PERIOD_DAYS[t]).toBeGreaterThan(0);
  });

  test('los períodos rápidos (PERIOD_QUICK) son un subconjunto de PERIOD_OPTIONS', () => {
    const shell = read('apps/web/public/eco-prototype/shell.js');
    const quick = shell.match(/const PERIOD_QUICK = \[([^\]]+)\]/);
    const all = shell.match(/const PERIOD_OPTIONS = \[([\s\S]*?)\];/);
    expect(quick && all).toBeTruthy();
    const keys = new Set([...all![1].matchAll(/\['([^']+)',/g)].map((x) => x[1]));
    for (const [, k] of quick![1].matchAll(/'([^']+)'/g)) expect(keys.has(k)).toBe(true);
  });
});

// AI-01 (cierre): una sola conexión con Claude. La conexión antigua
// (`packages/shared/src/bedrock.ts`) ya no existe y nadie fuera de
// `packages/shared/src/llm` habla con Bedrock para modelos Claude.
describe('AI-01 — conexión única con Claude', () => {
  const DIRS = ['apps/web/src', 'infra/lambda', 'packages/shared/src', 'packages/database/src'];
  // Excepciones nombradas: embeddings (Titan, no Claude) y la acción manual de eco-migration.
  const DIRECT_OK = new Set(['packages/shared/src/llm/client.ts', 'infra/lambda/lib/embeddings.ts', 'infra/lambda/migration/index.ts']);
  const files: string[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'deployed-snapshot' || e.name.startsWith('.')) continue;
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  DIRS.forEach(walk);

  test('la conexión antigua no existe ni se importa', () => {
    expect(fs.existsSync(path.join(REPO, 'packages/shared/src/bedrock.ts'))).toBe(false);
    const importers = files.filter((f) => /from ['"][^'"]*\/bedrock(\.ts)?['"]|import\(['"][^'"]*\/bedrock['"]\)/.test(read(f)));
    expect(importers).toEqual([]);
  });

  test('solo la conexión única invoca modelos en Bedrock', () => {
    const direct = files.filter((f) => /InvokeModel(WithResponseStream)?Command/.test(read(f)) && !DIRECT_OK.has(f));
    expect(direct).toEqual([]);
  });

  test('ninguna llamada queda sin nombre de tarea', () => {
    const legacy = files.filter((f) => /['"`]legacy\.(tool|stream|text)/.test(read(f)));
    expect(legacy).toEqual([]);
    expect(read('packages/shared/src/llm/calls.ts')).toContain('task: string;');
  });
});
