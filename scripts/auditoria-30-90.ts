/**
 * Auditoría 30 vs 90 días (spec-pendientes-2026-12-08, paquete B2) — ECO.
 *
 * SOLO LECTURA. No escribe en la base, no llama a Brandwatch, no invoca ningún
 * lambda salvo `eco-migration` con `custom-query` (SELECT) y, con `--bundle`,
 * `lambda:GetFunction` de `eco-ai-tasks` para comparar el código desplegado.
 *
 * Qué saca, por agencia y para `30D` y `3M` (90 días):
 *   1. La ventana efectiva de cada pantalla / ruta / lambda y el total que da
 *      cada una para el MISMO periodo nominal.
 *   2. Las métricas compuestas (neto, riesgo, salud) con el CÓDIGO REAL de
 *      `packages/shared/src/metrics.ts` y la base («lo usual») que usó cada una.
 *   3. La cobertura de la agencia contra el periodo anterior: qué deltas se
 *      pintan contra un periodo sin datos o parcial.
 *   4. El texto guardado de cada ventana: motor, modelo, fecha y cuántas
 *      menciones entraron después.
 *   5. El universo del resumen ejecutivo con y sin la bandera estricta.
 *   6. Narrativas y nube de términos: cobertura por ventana y referencia.
 *
 * Las consultas de las rutas se reproducen leyendo su código
 * (`apps/web/src/app/api/*`): las rutas van detrás de sesión y no se llaman.
 * Las funciones de `@eco/shared` se importan por ruta RELATIVA al worktree (el
 * symlink `node_modules/@eco/*` apunta al árbol principal, que puede estar
 * sucio) y corren contra un cliente que traduce cada consulta a `custom-query`.
 *
 * Uso (zsh, credenciales en el mismo comando, sin imprimirlas):
 *
 *   set -a && source <(grep -E '^(export )?AWS_' /Users/alegut/MyApps/eco_populicom/.env) && set +a && \
 *     node_modules/.bin/tsx scripts/auditoria-30-90.ts --agencias df,ddecpr,gobernadora \
 *       --out <carpeta>/auditoria.json [--bundle] [--hoy 2026-12-08]
 *
 *   --agencias  slugs separados por coma (por defecto: df,ddecpr,gobernadora)
 *   --out       guarda el resultado completo en JSON (por defecto no escribe)
 *   --bundle    descarga el bundle vivo de eco-ai-tasks y lo compara con
 *               origin/main (necesita `unzip` y `git`; escribe en --tmp)
 *   --tmp       carpeta temporal para el bundle (por defecto $SCRATCHPAD o $TMPDIR)
 *   --hoy       fija el «hoy» de Puerto Rico para las ventanas (YYYY-MM-DD).
 *               La ventana móvil de Menciones usa SIEMPRE el reloj de la base.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LambdaClient, InvokeCommand, GetFunctionCommand } from '@aws-sdk/client-lambda';
import {
  resolveWindow, closedWindowYmdInTZ, addDaysYmd, ymdInTimeZone, PERIOD_DAYS,
} from '../packages/shared/src/dates';
import {
  loadMetricsForWindow, loadHistoryBeforeWindow, longUsualNegShare, HISTORY_DAYS,
  SENTIMENT_SERIES_START, type HistoricalSnapshot,
} from '../packages/shared/src/metrics';
import { loadAgencyCoverage } from '../packages/shared/src/coverage';

// ───────────────────────── argumentos ─────────────────────────
const argv = process.argv.slice(2);
const arg = (name: string): string | null => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};
const SLUGS = (arg('agencias') ?? 'df,ddecpr,gobernadora').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = arg('out');
const WITH_BUNDLE = argv.includes('--bundle');
const TMP = arg('tmp') ?? process.env.SCRATCHPAD ?? process.env.TMPDIR ?? '.';
const HOY = arg('hoy');
const TZ = 'America/Puerto_Rico';
const NOW = HOY ? new Date(`${HOY}T12:00:00-04:00`) : new Date();
const PERIODS = ['30D', '3M'] as const;

// ───────────────────────── cliente de solo lectura ─────────────────────────
const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? 'us-east-1' });

/** Literal SQL de un parámetro. Solo lo que usan las consultas de este script. */
function literal(v: unknown): string {
  if (v == null) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('parámetro numérico no finito');
    return String(v);
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** `$1…$n` → literales. `custom-query` no admite parámetros. */
function inline(text: string, params: unknown[] = []): string {
  return text.replace(/\$(\d+)/g, (_, n) => {
    const i = Number(n) - 1;
    if (i >= params.length) throw new Error(`falta el parámetro $${n}`);
    return literal(params[i]);
  });
}

let enVuelo = 0;
const cola: Array<() => void> = [];
async function turno<T>(fn: () => Promise<T>): Promise<T> {
  if (enVuelo >= 3) await new Promise<void>((r) => cola.push(r));
  enVuelo++;
  try { return await fn(); } finally { enVuelo--; cola.shift()?.(); }
}

let consultas = 0;
async function q<R = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<{ rows: R[] }> {
  let sql = inline(text, params).trim().replace(/;\s*$/, '');
  // `custom-query` exige que empiece por SELECT: un WITH se envuelve.
  if (!/^select\b/i.test(sql)) sql = `SELECT * FROM (${sql}) _q`;
  if (/\b(insert|update|delete|drop|alter|truncate|create|grant)\b/i.test(sql.replace(/'[^']*'/g, ''))) {
    throw new Error('este script solo lee: consulta rechazada');
  }
  consultas++;
  return turno(async () => {
    const res = await lambda.send(new InvokeCommand({
      FunctionName: 'eco-migration',
      Payload: Buffer.from(JSON.stringify({ action: 'custom-query', query: sql })),
    }));
    const raw = JSON.parse(Buffer.from(res.Payload ?? []).toString('utf8') || '{}');
    if (res.FunctionError) throw new Error(`eco-migration: ${JSON.stringify(raw).slice(0, 300)}`);
    const body = typeof raw.body === 'string' ? JSON.parse(raw.body) : (raw.body ?? raw);
    if (raw.statusCode && raw.statusCode >= 400) throw new Error(`custom-query ${raw.statusCode}: ${JSON.stringify(body).slice(0, 300)}`);
    return { rows: (body.rows ?? body) as R[] };
  });
}
// Mismo shape que PgClientLike de @eco/shared.
const client = { query: q } as unknown as Parameters<typeof loadAgencyCoverage>[0];

// ───────────────────────── utilidades ─────────────────────────
const n = (v: unknown): number => Number(v ?? 0);
const pct = (cur: number, prev: number): number | null => (prev > 0 ? Number((((cur - prev) / prev) * 100).toFixed(1)) : null);
const diasEntre = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000) + 1;
const banda = (r: number | null): string =>
  r == null ? 'sin dato' : r < 0.25 ? 'NORMAL' : r < 0.40 ? 'ELEVADO' : r < 0.60 ? 'ALERTA' : 'CRISIS';
const fila = (cols: Array<string | number | null>, anchos: number[]): string =>
  cols.map((c, i) => String(c ?? '—').padEnd(anchos[i] ?? 12)).join(' ');
const out: Record<string, unknown> = { generado: new Date().toISOString(), hoyPR: ymdInTimeZone(NOW, TZ), agencias: {} };
const log = (s = ''): void => console.log(s);

const UNI = `is_duplicate = false AND (nlp_pertinence IS NULL OR nlp_pertinence <> 'baja')`;
const ESTRICTO = `is_duplicate = false AND nlp_pertinence IN ('alta','media')`;
const DIA_PR = `(published_at AT TIME ZONE '${TZ}')::date`;
const NEG = `COALESCE(nlp_sentiment, bw_sentiment) IN ('negativo','negative')`;
const POS = `COALESCE(nlp_sentiment, bw_sentiment) IN ('positivo','positive')`;

// ───────────────────────── 0. mapa de ventanas (leído del código) ─────────────────────────
/**
 * Qué función de ventana usa cada superficie. Es una lectura del código al
 * 8-dic-2026 (origin/main fb4f01d); si una ruta cambia, hay que actualizarla.
 *   hoy     = `resolveWindow` / `dashboardPresetWindowYmdInTZ`: N días AST que terminan HOY (parcial)
 *   ayer    = `closedWindowYmdInTZ`: N días AST que terminan AYER
 *   movil   = `new Date(); setDate(-N)`: desde el instante actual menos N×24 h, sin tope superior
 *   utc     = `published_at >= $ini::date AND < $fin::date + 1`: los días que le pasan, cortados en UTC
 *   propia  = no depende del selector de periodo
 */
const SUPERFICIES: Array<{ pantalla: string; ruta: string; archivo: string; ventana: string; nota: string }> = [
  { pantalla: 'Overview (tejas, termómetro, tópicos)', ruta: '/api/overview?period=', archivo: 'apps/web/src/app/api/overview/route.ts', ventana: 'hoy', nota: 'resolveWindow de @eco/shared' },
  { pantalla: 'Scorecard, Sentimiento, Tópicos, Geografía (carga base)', ruta: '/api/eco-data?period=', archivo: 'apps/web/src/app/api/eco-data/route.ts', ventana: 'hoy', nota: 'copia local de PERIOD_DAYS (con 24h/7d/30d/90d); una clave desconocida cae a 30 días en silencio' },
  { pantalla: 'Overview · texto del periodo', ruta: '/api/eco-insights?from&to', archivo: 'apps/web/src/app/api/eco-insights/route.ts', ventana: 'hoy', nota: 'la SPA manda from/to de /api/overview; la fila se guarda por (agencia, inicio, fin)' },
  { pantalla: 'Scorecard · resumen ejecutivo', ruta: '/api/eco-executive-summary?period=', archivo: 'apps/web/src/app/api/eco-executive-summary/route.ts', ventana: 'hoy', nota: 'resolveWindow; agregados SIN uopts (universo histórico fijo)' },
  { pantalla: 'Sentimiento · quién movió el NSS', ruta: '/api/sentiment/analysis?from&to', archivo: 'apps/web/src/app/api/sentiment/analysis/route.ts', ventana: 'hoy (por from/to) · ayer (si solo llega period)', nota: 'la SPA manda from/to de D.PERIOD; el respaldo por `period` es closedWindowYmdInTZ' },
  { pantalla: 'Geografía · mapa', ruta: '/api/eco-geo?period&from&to', archivo: 'apps/web/src/app/api/eco-geo/route.ts', ventana: 'hoy', nota: 'copia local de PERIOD_DAYS' },
  { pantalla: 'Geografía · análisis', ruta: '/api/geo/analysis?from&to', archivo: 'apps/web/src/app/api/geo/analysis/route.ts', ventana: 'hoy (por from/to) · ayer (si solo llega period)', nota: 'respaldo por `period` = closedWindowYmdInTZ' },
  { pantalla: 'Menciones · lista y su total', ruta: '/api/eco-mentions?period=', archivo: 'apps/web/src/lib/mentions/query.ts', ventana: 'movil', nota: 'screens.js baseParams() manda solo `period`: ventana móvil sin medianoche de PR' },
  { pantalla: 'Menciones · paneles de análisis', ruta: '/api/mentions/analysis?from&to', archivo: 'apps/web/src/app/api/mentions/analysis/route.ts', ventana: 'hoy', nota: 'from/to de D.PERIOD' },
  { pantalla: 'Modales y drill-downs', ruta: '/api/eco-mentions?from&to', archivo: 'apps/web/public/eco-prototype/shell.js', ventana: 'hoy', nota: 'ecoLoadedWindow(): bordes explícitos' },
  { pantalla: 'Tópicos · descripción', ruta: '/api/eco-topic-description?period=', archivo: 'apps/web/src/app/api/eco-topic-description/route.ts', ventana: 'hoy', nota: 'copia local de PERIOD_DAYS (sin 2M)' },
  { pantalla: 'Nube de términos', ruta: '/api/eco-terms?period=', archivo: 'apps/web/src/lib/terms/query.ts', ventana: 'hoy', nota: 'referencia: min(180, max(30, 3×N)) días anteriores al inicio' },
  { pantalla: 'Narrativas', ruta: '/api/narrative/overview?agency=', archivo: 'apps/web/src/lib/narrative/compute.ts', ventana: 'propia', nota: 'no recibe periodo: mapa de 26 semanas que termina ayer' },
  { pantalla: 'Gabinete', ruta: '/api/exec-overview?period=', archivo: 'apps/web/src/app/api/exec-overview/route.ts', ventana: 'hoy', nota: 'copia local de PERIOD_DAYS' },
  { pantalla: 'eco-ai-tasks · totales del prompt', ruta: 'lambda period-insights', archivo: 'infra/lambda/ai-tasks/aggregates.ts (buildSentimentReport)', ventana: 'hoy (los días que manda la web)', nota: 'días AST, universo histórico' },
  { pantalla: 'eco-ai-tasks · fuentes, autores, municipios, emociones y muestra', ruta: 'lambda period-insights', archivo: 'infra/lambda/ai-tasks/aggregates.ts', ventana: 'utc', nota: 'corte en UTC y sin filtro de pertinencia (la muestra sí: alta/media, 20 por interacción)' },
];

// ───────────────────────── auditoría por agencia ─────────────────────────
interface Agencia { id: string; slug: string; name: string }

async function auditar(ag: Agencia): Promise<Record<string, unknown>> {
  const res: Record<string, unknown> = { slug: ag.slug };
  log(`\n${'═'.repeat(100)}\n  ${ag.slug.toUpperCase()} — ${ag.name}\n${'═'.repeat(100)}`);

  const cov = await loadAgencyCoverage(client, ag.id);
  const primera = (await q<{ d: string }>(`SELECT MIN(${DIA_PR})::text AS d FROM mentions WHERE agency_id = $1`, [ag.id])).rows[0]?.d ?? null;
  log(`Cobertura continua desde ${cov.startYmd} (primera mención suelta: ${primera}); quiebre de serie del sentimiento: ${SENTIMENT_SERIES_START}`);
  res.cobertura = { inicio: cov.startYmd, primeraMencion: primera, importada: cov.importFed };

  const periodos: Record<string, unknown> = {};
  for (const period of PERIODS) {
    const days = PERIOD_DAYS[period];
    const w = resolveWindow({ period, now: NOW, timeZone: TZ })!;
    const c = closedWindowYmdInTZ(days, NOW, TZ);
    const P: Record<string, unknown> = { ventana: w, ventanaCerrada: c };
    log(`\n── ${period} (${days} días) ─ ventana ${w.startYmd} → ${w.endYmd} (incluye hoy) · anterior ${w.prevStartYmd} → ${w.prevEndYmd}`);

    // 1) Totales que da cada superficie para el MISMO periodo nominal.
    const t = (await q<Record<string, string>>(
      `SELECT
         COUNT(*) FILTER (WHERE ${UNI} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS tejas,
         COUNT(*) FILTER (WHERE ${UNI} AND ${NEG} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS tejas_neg,
         COUNT(*) FILTER (WHERE ${UNI} AND ${POS} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS tejas_pos,
         COUNT(*) FILTER (WHERE ${UNI} AND published_at >= $2::date::timestamp AT TIME ZONE '${TZ}'
                            AND published_at <= ($3::date + 1)::timestamp AT TIME ZONE '${TZ}' - INTERVAL '1 millisecond')::int AS tejas_instantes,
         COUNT(*) FILTER (WHERE ${ESTRICTO} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS estricto,
         COUNT(*) FILTER (WHERE ${ESTRICTO} AND ${NEG} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS estricto_neg,
         COUNT(*) FILTER (WHERE ${ESTRICTO} AND ${POS} AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS estricto_pos,
         COUNT(*) FILTER (WHERE is_duplicate = false AND nlp_pertinence IS NULL AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS pendientes_nlp,
         COUNT(*) FILTER (WHERE is_duplicate = false AND ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS sin_filtro_pertinencia,
         COUNT(*) FILTER (WHERE ${DIA_PR} BETWEEN $2::date AND $3::date)::int AS crudo,
         COUNT(*) FILTER (WHERE ${UNI} AND published_at >= now() - ($6::int * INTERVAL '1 day'))::int AS menciones_movil,
         COUNT(*) FILTER (WHERE ${UNI} AND ${DIA_PR} BETWEEN $4::date AND $5::date)::int AS cerrada_ayer,
         COUNT(*) FILTER (WHERE ${UNI} AND ${DIA_PR} = $3::date)::int AS hoy_parcial,
         COUNT(*) FILTER (WHERE ${UNI} AND ${DIA_PR} = ($2::date - 1))::int AS dia_anterior_al_inicio,
         COUNT(*) FILTER (WHERE is_duplicate = false AND published_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
                            AND published_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS lambda_utc_sin_pertinencia,
         COUNT(*) FILTER (WHERE ${UNI} AND published_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
                            AND published_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS lambda_utc_universo,
         COUNT(*) FILTER (WHERE ${ESTRICTO} AND published_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
                            AND published_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS lambda_muestra_poblacion
       FROM mentions
      WHERE agency_id = $1 AND published_at >= ($2::date - 3)::timestamp AT TIME ZONE 'UTC'`,
      [ag.id, w.startYmd, w.endYmd, c.startYmd, c.endYmd, days],
    )).rows[0];
    const tot = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, n(v)]));
    P.totales = tot;
    const base = tot.tejas;
    const dif = (v: number): string => (v === base ? '=' : `${v - base > 0 ? '+' : ''}${v - base} (${(((v - base) / Math.max(1, base)) * 100).toFixed(1)}%)`);
    const A = [62, 9, 18];
    log(fila(['  superficie', 'total', 'vs tejas'], A));
    log(fila(['  Tejas: Overview y eco-data (días AST, termina hoy)', tot.tejas, 'referencia'], A));
    log(fila(['  eco-data con bordes de instante (baseWhere de Drizzle)', tot.tejas_instantes, dif(tot.tejas_instantes)], A));
    log(fila(['  Menciones · lista (ventana móvil now − N×24 h)', tot.menciones_movil, dif(tot.menciones_movil)], A));
    log(fila(['  Respaldo «cerrada ayer» de sentiment/geo/analysis', tot.cerrada_ayer, dif(tot.cerrada_ayer)], A));
    log(fila(['  Lambda · fuentes/autores/municipios (UTC, sin pertinencia)', tot.lambda_utc_sin_pertinencia, dif(tot.lambda_utc_sin_pertinencia)], A));
    log(fila(['  Mismo universo que las tejas pero cortado en UTC', tot.lambda_utc_universo, dif(tot.lambda_utc_universo)], A));
    log(fila(['  Universo estricto (alta/media) — bandera apagada hoy', tot.estricto, dif(tot.estricto)], A));
    log(`  (hoy parcial: ${tot.hoy_parcial} · día anterior al inicio: ${tot.dia_anterior_al_inicio} · pendientes de NLP: ${tot.pendientes_nlp} · crudo con duplicados: ${tot.crudo})`);

    // 2) Métricas con el código real y la base que usó cada una.
    const [cur, prev, hist] = await Promise.all([
      loadMetricsForWindow(client, ag.id, w.startYmd, w.endYmd),
      loadMetricsForWindow(client, ag.id, w.prevStartYmd, w.prevEndYmd),
      loadHistoryBeforeWindow(client, ag.id, w.startYmd),
    ]);
    const corta = hist.slice(0, 30);
    const resumenHist = (h: HistoricalSnapshot[]): { dias: number; desde: string | null; hasta: string | null; menciones: number; negativas: number; negShare: number | null } => {
      const m = h.reduce((a, x) => a + x.totalMentions, 0);
      const ng = h.reduce((a, x) => a + x.negativeCount, 0);
      return {
        dias: h.length,
        desde: h.length ? String(h[h.length - 1].date).slice(0, 10) : null,
        hasta: h.length ? String(h[0].date).slice(0, 10) : null,
        menciones: m, negativas: ng, negShare: m > 0 ? Number((ng / m).toFixed(3)) : null,
      };
    };
    const hc = resumenHist(corta);
    const hl = resumenHist(hist.slice(0, HISTORY_DAYS));
    const larga = longUsualNegShare(hist);
    const usaLarga = hc.negShare != null && larga != null && hc.negShare - larga > 0.05;
    P.metricas = {
      nss: cur.nss, nssAnterior: prev.nss,
      riesgo: cur.crisisRiskScore, riesgoAnterior: prev.crisisRiskScore, banda: banda(cur.crisisRiskScore),
      severidad: cur.crisisSeverity, velocidad: cur.crisisVelocity, confianza: cur.crisisConfidence,
      negShare: cur.crisisNegShare, loUsual: cur.crisisBaselineNegShare,
      salud: cur.brandHealthIndex != null ? Number((1 + cur.brandHealthIndex * 9).toFixed(1)) : null,
      saludAnterior: prev.brandHealthIndex != null ? Number((1 + prev.brandHealthIndex * 9).toFixed(1)) : null,
      polarizacion: cur.polarizationIndex, zVolumen: cur.volumeAnomalyZscore,
      baseCorta: hc, baseLarga: { ...hl, negSharePonderada: larga != null ? Number(larga.toFixed(3)) : null }, usaReferenciaLarga: usaLarga,
      lowSampleAnterior: prev.lowSample, totalAnterior: prev.totals.total,
    };
    log(`  Neto ${cur.nss} (anterior ${prev.nss}) · Riesgo ${cur.crisisRiskScore} ${banda(cur.crisisRiskScore)} (anterior ${prev.crisisRiskScore}) · Salud ${(P.metricas as { salud: number | null }).salud}/10`);
    log(`  Riesgo = confianza ${cur.crisisConfidence} × (½·severidad ${cur.crisisSeverity} + ½·velocidad ${cur.crisisVelocity}); negativas ${(n(cur.crisisNegShare) * 100).toFixed(1)}% vs lo usual ${cur.crisisBaselineNegShare != null ? (cur.crisisBaselineNegShare * 100).toFixed(1) + '%' : 'sin base'}`);
    log(`  Base corta (30 snapshots antes del inicio): ${hc.desde} → ${hc.hasta}, ${hc.dias} días, ${hc.menciones} menciones, ${hc.negShare != null ? (hc.negShare * 100).toFixed(1) : '—'}% negativas`);
    log(`  Base larga (hasta 90, desde cobertura y quiebre): ${hl.desde} → ${hl.hasta}, ${hl.dias} días, ponderada ${larga != null ? (larga * 100).toFixed(1) + '%' : '—'} → usa ${usaLarga ? 'la LARGA' : 'la corta'}`);

    // 3) Cobertura del periodo anterior y deltas que se pintan.
    const prevDias = (await q<{ con: string; menc: string }>(
      `SELECT COUNT(DISTINCT ${DIA_PR})::int AS con, COUNT(*)::int AS menc
         FROM mentions WHERE agency_id = $1 AND ${UNI} AND ${DIA_PR} BETWEEN $2::date AND $3::date`,
      [ag.id, w.prevStartYmd, w.prevEndYmd],
    )).rows[0];
    const cubiertos = cov.startYmd == null ? 0 : cov.startYmd <= w.prevStartYmd ? days : cov.startYmd > w.prevEndYmd ? 0 : diasEntre(cov.startYmd, w.prevEndYmd);
    const cortaSerie = w.prevStartYmd < SENTIMENT_SERIES_START;
    const prevEnCobertura = cubiertos > 0 && cubiertos < days
      ? n((await q<{ c: string }>(
        `SELECT COUNT(*)::int AS c FROM mentions WHERE agency_id = $1 AND ${UNI} AND ${DIA_PR} BETWEEN $2::date AND $3::date`,
        [ag.id, cov.startYmd, w.prevEndYmd],
      )).rows[0].c)
      : n(prevDias.menc);
    const deltaPintado = pct(base, n(prevDias.menc));
    const tasaCur = base / days;
    const tasaPrev = cubiertos > 0 ? prevEnCobertura / cubiertos : null;
    const deltaComparable = tasaPrev && tasaPrev > 0 ? Number((((tasaCur - tasaPrev) / tasaPrev) * 100).toFixed(1)) : null;
    P.anterior = {
      inicio: w.prevStartYmd, fin: w.prevEndYmd, diasCubiertos: cubiertos, dias: days, diasConMenciones: n(prevDias.con),
      total: n(prevDias.menc), totalEnCobertura: prevEnCobertura, cruzaQuiebreDeSerie: cortaSerie,
      deltaVolumenPintado: deltaPintado, deltaVolumenPorDiaCubierto: deltaComparable,
      deltaNss: cur.nss != null && prev.nss != null ? Number((cur.nss - prev.nss).toFixed(1)) : null,
      deltaRiesgoPts: cur.crisisRiskScore != null && prev.crisisRiskScore != null ? Math.round((cur.crisisRiskScore - prev.crisisRiskScore) * 100) : null,
    };
    log(`  Periodo anterior: ${cubiertos} de ${days} días dentro de la cobertura (${n(prevDias.con)} con menciones); total ${n(prevDias.menc)}${cortaSerie ? ' · CRUZA el quiebre de serie del 20-abr' : ''}`);
    log(`  Δ volumen que se pinta: ${deltaPintado == null ? 'sin base' : (deltaPintado > 0 ? '+' : '') + deltaPintado + '%'} · por día cubierto: ${deltaComparable == null ? '—' : (deltaComparable > 0 ? '+' : '') + deltaComparable + '%'} · Δ neto ${(P.anterior as { deltaNss: number | null }).deltaNss} · Δ riesgo ${(P.anterior as { deltaRiesgoPts: number | null }).deltaRiesgoPts} pts`);

    // 4) Texto guardado: el de la ventana de hoy y el más reciente de ese largo.
    const textos = (await q<Record<string, string | null>>(
      `SELECT tabla, period_start_date::text AS ini, period_end_date::text AS fin, model_used, composer_version,
              generated_at, con_texto, largo, lede_v
         FROM (
           SELECT 'overview_period_insights' AS tabla, period_start_date, period_end_date, model_used, composer_version, generated_at,
                  (daily_summary IS NOT NULL) AS con_texto, length(daily_summary) AS largo, (lede->>'v') AS lede_v,
                  row_number() OVER (ORDER BY period_end_date DESC, generated_at DESC) AS rn
             FROM overview_period_insights
            WHERE agency_id = $1 AND (period_end_date - period_start_date + 1) = $2
           UNION ALL
           SELECT 'executive_summaries_cache', period_start_date, period_end_date, model_used, payload->>'composer_version', generated_at,
                  TRUE, length(payload::text), NULL,
                  row_number() OVER (ORDER BY period_end_date DESC, generated_at DESC)
             FROM executive_summaries_cache
            WHERE agency_id = $1 AND (period_end_date - period_start_date + 1) = $2
         ) x WHERE rn <= 2 ORDER BY tabla, fin DESC`,
      [ag.id, days],
    )).rows;
    const filasTexto: Array<Record<string, unknown>> = [];
    for (const r of textos) {
      const f = (await q<{ total: string; newer: string }>(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE m.ingested_at > $4::timestamptz)::int AS newer
           FROM mentions m
          WHERE m.agency_id = $1 AND m.is_duplicate = false AND (m.nlp_pertinence IS NULL OR m.nlp_pertinence <> 'baja')
            AND m.published_at >= ($2::date::timestamp AT TIME ZONE '${TZ}')
            AND m.published_at <  (($3::date + 1)::timestamp AT TIME ZONE '${TZ}')`,
        [ag.id, r.ini, r.fin, r.generated_at],
      )).rows[0];
      const total = n(f.total); const newer = n(f.newer);
      const umbral = Math.max(2, Math.ceil(total * 0.05));
      const row = {
        tabla: r.tabla, ini: r.ini, fin: r.fin, esLaDeHoy: r.fin === w.endYmd && r.ini === w.startYmd,
        modelo: r.model_used, motor: r.composer_version ?? 'legacy (NULL)', generado: r.generated_at,
        conTexto: r.con_texto, largo: r.largo != null ? n(r.largo) : null, ledeV: r.lede_v,
        totalHoy: total, entraronDespues: newer, umbral5pct: umbral, vieja: newer >= umbral,
      };
      filasTexto.push(row);
      log(`  Texto ${String(r.tabla).padEnd(26)} ${r.ini}→${r.fin}${row.esLaDeHoy ? ' (HOY)' : ''} · ${row.motor} · ${r.model_used} · ${String(r.generated_at).slice(0, 16)} · después entraron ${newer} de ${total} (umbral ${umbral}${row.vieja ? ' → VIEJA' : ''})${r.tabla === 'overview_period_insights' && n(r.largo) === 1400 ? ' · cortado en 1400' : ''}`);
    }
    if (!textos.length) log('  Texto guardado: ninguno para una ventana de este largo');
    P.textos = filasTexto;

    // 5) Muestra del prompt del texto del periodo: 20 menciones sea cual sea el largo.
    //    Misma consulta que `loadSamples` de infra/lambda/ai-tasks/aggregates.ts: de qué días salen.
    const mu = (await q<Record<string, string>>(
      `SELECT COUNT(*)::int AS n, MIN(${DIA_PR})::text AS desde, MAX(${DIA_PR})::text AS hasta,
              COUNT(*) FILTER (WHERE ${DIA_PR} > ($3::date - 30))::int AS en_ultimos_30,
              COUNT(*) FILTER (WHERE ${NEG})::int AS negativas
         FROM (SELECT * FROM mentions m
                WHERE m.agency_id = $1 AND m.is_duplicate = false
                  AND m.published_at >= ($2::date) AND m.published_at < (($3::date) + INTERVAL '1 day')
                  AND m.nlp_pertinence IN ('alta','media')
                ORDER BY COALESCE(m.engagement_score, 0) DESC, m.published_at DESC LIMIT 20) x`,
      [ag.id, w.startYmd, w.endYmd],
    )).rows[0];
    P.muestraLambda = {
      poblacion: tot.lambda_muestra_poblacion, tope: 20, cuota: Number(((20 / Math.max(1, tot.lambda_muestra_poblacion)) * 100).toFixed(2)),
      desde: mu.desde, hasta: mu.hasta, enUltimos30Dias: n(mu.en_ultimos_30), negativas: n(mu.negativas),
    };
    log(`  Muestra del prompt (legacy): 20 de ${tot.lambda_muestra_poblacion} menciones alta/media = ${(P.muestraLambda as { cuota: number }).cuota}% · publicadas entre ${mu.desde} y ${mu.hasta}; ${n(mu.en_ultimos_30)} de ${n(mu.n)} en los últimos 30 días · ${n(mu.negativas)} negativas`);

    // 6) Narrativas: cuánto de la ventana tiene historia y cuánto duran.
    const narr = (await q<Record<string, string>>(
      `WITH u AS (
         SELECT m.id, EXISTS (
                  SELECT 1 FROM narrative_mentions nm JOIN narratives nv ON nv.id = nm.narrative_id
                   WHERE nm.mention_id = m.id AND nm.is_primary = true AND nv.merged_into_id IS NULL) AS con
           FROM mentions m
          WHERE m.agency_id = $1 AND m.${UNI.replace(/nlp_pertinence/g, 'm.nlp_pertinence')}
            AND (m.published_at AT TIME ZONE '${TZ}')::date BETWEEN $2::date AND $3::date
       ), nv AS (
         SELECT nm.narrative_id, MIN(m.published_at) AS a, MAX(m.published_at) AS b, COUNT(*) AS c
           FROM narrative_mentions nm JOIN mentions m ON m.id = nm.mention_id
           JOIN narratives x ON x.id = nm.narrative_id
          WHERE x.agency_id = $1 AND x.merged_into_id IS NULL AND nm.is_primary = true
          GROUP BY 1
         HAVING MAX(m.published_at) >= ($2::date::timestamp AT TIME ZONE '${TZ}')
       )
       SELECT (SELECT COUNT(*) FROM u)::int AS universo,
              (SELECT COUNT(*) FROM u WHERE con)::int AS con_historia,
              (SELECT COUNT(*) FROM nv)::int AS narrativas,
              (SELECT COUNT(*) FROM nv WHERE b - a > INTERVAL '21 days')::int AS de_mas_de_21_dias,
              (SELECT COUNT(*) FROM nv WHERE a < ($2::date::timestamp AT TIME ZONE '${TZ}'))::int AS empezaron_antes`,
      [ag.id, w.startYmd, w.endYmd],
    )).rows[0];
    P.narrativas = {
      universo: n(narr.universo), conHistoria: n(narr.con_historia), sinHistoria: n(narr.universo) - n(narr.con_historia),
      cuotaConHistoria: Number(((n(narr.con_historia) / Math.max(1, n(narr.universo))) * 100).toFixed(1)),
      narrativas: n(narr.narrativas), deMasDe21Dias: n(narr.de_mas_de_21_dias), empezaronAntes: n(narr.empezaron_antes),
    };
    log(`  Narrativas: ${n(narr.con_historia)} de ${n(narr.universo)} menciones con historia (${(P.narrativas as { cuotaConHistoria: number }).cuotaConHistoria}%); ${n(narr.narrativas)} historias vivas en la ventana, ${n(narr.de_mas_de_21_dias)} duran más de 21 días, ${n(narr.empezaron_antes)} empezaron antes del inicio`);

    // 7) Nube de términos: referencia de min(180, max(30, 3×N)) días antes del inicio.
    const refDays = Math.min(180, Math.max(30, days * 3));
    const refIni = addDaysYmd(w.startYmd, -refDays);
    const ref = (await q<{ c: string; dias: string }>(
      `SELECT COUNT(*)::int AS c, COUNT(DISTINCT ${DIA_PR})::int AS dias FROM mentions
        WHERE agency_id = $1 AND ${UNI} AND ${DIA_PR} >= $2::date AND ${DIA_PR} < $3::date`,
      [ag.id, refIni, w.startYmd],
    )).rows[0];
    const refCub = cov.startYmd == null ? 0 : cov.startYmd <= refIni ? refDays : cov.startYmd >= w.startYmd ? 0 : diasEntre(cov.startYmd, addDaysYmd(w.startYmd, -1));
    P.terminos = { refDays, refInicio: refIni, refFin: addDaysYmd(w.startYmd, -1), menciones: n(ref.c), diasConMenciones: n(ref.dias), diasCubiertos: refCub };
    log(`  Nube de términos: referencia de ${refDays} días (${refIni} → ${addDaysYmd(w.startYmd, -1)}), ${refCub} dentro de la cobertura, ${n(ref.c)} menciones`);

    periodos[period] = P;
  }
  res.periodos = periodos;

  // Resumen 30 vs 90.
  const a = periodos['30D'] as { metricas: Record<string, unknown>; totales: Record<string, number>; anterior: Record<string, unknown> };
  const b = periodos['3M'] as typeof a;
  log(`\n  30D vs 3M → menciones ${a.totales.tejas} / ${b.totales.tejas} · neto ${a.metricas.nss} / ${b.metricas.nss} · riesgo ${a.metricas.riesgo} ${a.metricas.banda} / ${b.metricas.riesgo} ${b.metricas.banda} · lo usual ${a.metricas.loUsual} / ${b.metricas.loUsual} · Δ volumen ${a.anterior.deltaVolumenPintado}% / ${b.anterior.deltaVolumenPintado}%`);
  return res;
}

// ───────────────────────── bundle vivo de eco-ai-tasks ─────────────────────────
async function compararBundle(): Promise<Record<string, unknown>> {
  log(`\n${'═'.repeat(100)}\n  eco-ai-tasks: bundle vivo contra origin/main\n${'═'.repeat(100)}`);
  const fn = await lambda.send(new GetFunctionCommand({ FunctionName: 'eco-ai-tasks' }));
  const cfg = fn.Configuration ?? {};
  const env = Object.keys(cfg.Environment?.Variables ?? {});
  const banderas = Object.fromEntries(Object.entries(cfg.Environment?.Variables ?? {}).filter(([k]) => /COMPOSER|UNIVERSE|MODEL_ID/.test(k)));
  // Carpeta nueva y vacía para lo descargado; nada de aquí se ejecuta.
  const dir = join(TMP, `eco-ai-tasks-bundle-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const zip = join(dir, 'f.zip');
  const r = await fetch(fn.Code!.Location!);
  writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  execFileSync('unzip', ['-o', '-q', zip, '-d', dir]);
  const map = JSON.parse(readFileSync(join(dir, 'index.js.map'), 'utf8')) as { sources: string[]; sourcesContent?: string[] };
  const git = (args: string[], input?: string): string => {
    try { return execFileSync('git', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
  };
  const archivos: Array<Record<string, unknown>> = [];
  map.sources.forEach((s, i) => {
    if (s.includes('node_modules')) return;
    const k = ['infra/lambda/', 'packages/'].map((p) => s.indexOf(p)).find((x) => x >= 0);
    const path = k != null ? s.slice(k) : s;
    const contenido = map.sourcesContent?.[i] ?? '';
    const blob = git(['hash-object', '--stdin'], contenido);
    const enMain = git(['rev-parse', `origin/main:${path}`]);
    let commit: string | null = null; let detras = 0;
    if (blob !== enMain) {
      const hist = git(['log', 'origin/main', '--format=%h %ad %s', '--date=short', '--', path]).split('\n').filter(Boolean);
      const idx = hist.findIndex((l) => git(['rev-parse', `${l.split(' ')[0]}:${path}`]) === blob);
      commit = idx >= 0 ? hist[idx] : null; detras = idx >= 0 ? idx : -1;
    }
    archivos.push({ path, igual: blob === enMain, commitDelBundle: commit, commitsDetras: detras });
  });
  const distintos = archivos.filter((x) => !x.igual);
  const sinCommit = distintos.filter((x) => x.commitsDetras === -1);
  log(`  LastModified ${cfg.LastModified} · ${cfg.CodeSize} bytes · timeout ${cfg.Timeout}s · variables: ${env.join(', ')}`);
  log(`  Banderas: ${JSON.stringify(banderas)} (COMPOSER_WEB_AGENCIES ${env.includes('COMPOSER_WEB_AGENCIES') ? 'DEFINIDA' : 'no definida'})`);
  log(`  ${archivos.length} fuentes propias: ${archivos.length - distintos.length} iguales a origin/main, ${distintos.length} distintas; ${sinCommit.length} sin commit que las explique (drift)`);
  for (const x of distintos) log(`   · ${String(x.path).padEnd(62)} ${x.commitsDetras === -1 ? 'SIN COMMIT IGUAL' : `${x.commitsDetras} commit(s) detrás · ${String(x.commitDelBundle).slice(0, 70)}`}`);
  const js = readFileSync(join(dir, 'index.js'), 'utf8');
  const tieneMotor = /MAX_COMPOSER_WINDOW_DAYS|composer_version/.test(js);
  log(`  ¿El bundle trae el motor de redacción (WP-8)? ${tieneMotor ? 'sí' : 'NO'}`);
  return { lastModified: cfg.LastModified, codeSha256: cfg.CodeSha256, variables: env, banderas, archivos, tieneMotor, carpeta: dir };
}

// ───────────────────────── principal ─────────────────────────
async function main(): Promise<void> {
  const reloj = (await q<{ ahora: string; pr: string; tz: string }>(
    `SELECT now()::text AS ahora, (now() AT TIME ZONE '${TZ}')::text AS pr, current_setting('TimeZone') AS tz`,
  )).rows[0];
  log(`Auditoría 30 vs 90 días · ECO · base: ${reloj.ahora} (PR ${reloj.pr.slice(0, 16)}; TimeZone de la sesión: ${reloj.tz})`);
  out.reloj = reloj;

  log(`\nVentana de cada superficie (leído del código; ver SUPERFICIES en este archivo):`);
  for (const s of SUPERFICIES) log(`  ${s.pantalla.padEnd(58)} ${s.ventana.padEnd(44)} ${s.archivo}`);
  out.superficies = SUPERFICIES;

  const ags = (await q<Agencia>(
    `SELECT id::text AS id, slug, name FROM agencies WHERE slug IN (${SLUGS.map(literal).join(',')})`,
  )).rows;
  for (const slug of SLUGS) {
    const ag = ags.find((x) => x.slug === slug);
    if (!ag) { log(`\n[!] agencia desconocida: ${slug}`); continue; }
    (out.agencias as Record<string, unknown>)[slug] = await auditar(ag);
  }

  // Textos guardados, todas las agencias: ¿algún motor distinto del legacy?
  const motores = (await q<Record<string, string>>(
    `SELECT tabla, motor, model_used, n::int, primero::text, ultimo::text FROM (
       SELECT 'overview_period_insights' AS tabla, COALESCE(composer_version, 'legacy (NULL)') AS motor, model_used,
              COUNT(*) AS n, MIN(generated_at) AS primero, MAX(generated_at) AS ultimo
         FROM overview_period_insights GROUP BY 1, 2, 3
       UNION ALL
       SELECT 'executive_summaries_cache', COALESCE(payload->>'composer_version', 'legacy (NULL)'), model_used,
              COUNT(*), MIN(generated_at), MAX(generated_at)
         FROM executive_summaries_cache GROUP BY 1, 2, 3
       UNION ALL
       SELECT 'metric_insights_cache', COALESCE(composer_version, 'legacy (NULL)'), model_used,
              COUNT(*), MIN(generated_at), MAX(generated_at)
         FROM metric_insights_cache GROUP BY 1, 2, 3
     ) x ORDER BY tabla, ultimo DESC`,
  )).rows;
  log(`\nMotor y modelo de TODOS los textos guardados:`);
  for (const m of motores) log(`  ${m.tabla.padEnd(28)} ${String(m.motor).padEnd(16)} ${String(m.model_used).padEnd(36)} ${String(m.n).padStart(5)} filas · ${m.primero.slice(0, 10)} → ${m.ultimo.slice(0, 10)}`);
  const cortados = (await q<{ dias: string; n: string; al_tope: string }>(
    `SELECT CASE WHEN d <= 7 THEN '≤7' WHEN d <= 31 THEN '8–31' ELSE '>31' END AS dias,
            COUNT(*)::int AS n, COUNT(*) FILTER (WHERE largo = 1400)::int AS al_tope
       FROM (SELECT (period_end_date - period_start_date + 1) AS d, length(daily_summary) AS largo
               FROM overview_period_insights WHERE daily_summary IS NOT NULL) x GROUP BY 1 ORDER BY 1`,
  )).rows;
  log(`Textos del periodo que miden exactamente 1400 caracteres (el .slice(0, 1400) del lambda):`);
  for (const c of cortados) log(`  ventanas de ${c.dias.padEnd(5)} días: ${c.al_tope} de ${c.n}`);
  out.motores = motores; out.cortadosEn1400 = cortados;

  if (WITH_BUNDLE) out.bundle = await compararBundle();

  log(`\n${consultas} consultas de solo lectura.`);
  if (OUT) { writeFileSync(OUT, JSON.stringify(out, null, 2)); log(`Resultado completo en ${OUT}`); }
}

main().catch((e) => { console.error(`\n[error] ${(e as Error).message}`); process.exit(1); });
