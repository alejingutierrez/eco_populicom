/**
 * Paquete A (spec-pendientes-2026-12-08) · A1: backtest de la sensibilidad del
 * aviso de crisis POR AGENCIA. SOLO LECTURA: todo sale del lambda
 * eco-migration (custom-query, solo SELECT). No llama a Brandwatch, no escribe
 * en la base, no invoca ningún otro lambda y no cambia ningún umbral.
 *
 * Uso:
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/backtest-alertas.ts
 *   node_modules/.bin/tsx scripts/backtest-alertas.ts --dias 150 --hasta 2026-12-07 \
 *       --agencias ddecpr,df,gobernadora,aaa --json /ruta/backtest.json
 *   node_modules/.bin/tsx scripts/backtest-alertas.ts --menciones /ruta/carpeta
 *
 * Opciones:
 *   --dias N         días cerrados de la ventana (por defecto 150)
 *   --hasta YMD      último día de la ventana, día de Puerto Rico (por defecto ayer)
 *   --agencias a,b   slugs (por defecto ddecpr,df,gobernadora,aaa)
 *   --formula YMD    desde qué día los avisos reales se decidieron con la fórmula
 *                    vigente (por defecto 2026-10-30, despliegue de V5.3)
 *   --json RUTA      además del texto, deja todo en un JSON
 *   --etiquetas RUTA etiquetas de A2 (docs/tecnica/backtest-alertas-eco-2026-12-etiquetas.json):
 *                    cruza cada umbral con «merecía / repetición / no / dudoso»
 *   --menciones DIR  para A2: por cada día de la lista de etiquetado deja
 *                    DIR/<slug>-<día>.json con las negativas y las más compartidas
 *                    (título, medio, resumen NLP). Una consulta por día.
 *
 * Qué simula y qué NO (léelo antes de usar las cifras):
 *
 *  1. La regla es la de `evaluateCrisisAlerts` (infra/lambda/metrics-calculator):
 *     un día está «sobre el umbral» si crisis_risk_score >= crisis_min Y
 *     crisis_severity >= severity_min. severity_min y la espera se leen de la
 *     regla de cada agencia (hoy 0.50 y 12 h en todas); crisis_min es la rejilla.
 *  2. Los episodios siguen `decideCrisisEpisode` (packages/shared/src/crisis/
 *     episode.ts), que se importa tal cual: primer aviso al cruzar, reaviso si
 *     sigue arriba pasada la espera, cierre a las 8 a.m. del primer día cerrado
 *     bajo el umbral posterior al último aviso.
 *  3. Resolución DIARIA. El evaluador real corre cada 5 minutos sobre el día en
 *     curso, y aquí solo existe el valor FINAL de cada día. Consecuencias:
 *       - un día que cruzó a media tarde y cerró abajo (o al revés) no se ve;
 *       - con 12 h de espera caben hasta 2 avisos por día sobre el umbral: se
 *         da el mínimo (1 por día arriba) y el máximo (2 por día).
 *     La simulación coloca la evaluación de cada día a las 18:00 de PR.
 *  4. Los valores guardados son los de la fórmula de HOY (los snapshots se
 *     recalculan). Los avisos reales anteriores a `--formula` se decidieron con
 *     otra fórmula (V4 hasta el 8-oct, V5–V5.2 hasta el 30-oct): se listan, pero
 *     la comparación real-contra-simulado solo vale desde esa fecha.
 *  5. La ventana de cada agencia se recorta a su cobertura: desde el primer día
 *     con menciones en 4 de 7 (misma regla que coverage.ts, medida aquí sobre
 *     los snapshots) hasta el último día con menciones si la agencia está
 *     archivada (sin proyecto de Brandwatch).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEcoMigrationClient } from './lib/eco-migration-client.ts';
import { decideCrisisEpisode } from '../packages/shared/src/crisis/episode.ts';

const GRID = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6];
const CURRENT = 0.4;
const SUGGEST_FLOOR = 0.4;
const SUGGEST_CAP = 0.55;
const TZ = 'America/Puerto_Rico';

// ---------------------------------------------------------------- argumentos
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const ymdPR = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const DAYS = Number(arg('dias') ?? 150);
const END = arg('hasta') ?? addDays(ymdPR(new Date()), -1);
const START = addDays(END, -(DAYS - 1));
const SLUGS = (arg('agencias') ?? 'ddecpr,df,gobernadora,aaa').split(',').map((s) => s.trim()).filter(Boolean);
const FORMULA_SINCE = arg('formula') ?? '2026-10-30';
for (const v of [END, FORMULA_SINCE]) if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`Fecha no válida: ${v}`);
for (const s of SLUGS) if (!/^[a-z0-9-]+$/.test(s)) throw new Error(`Slug no válido: ${s}`);

// ---------------------------------------------------------------- tipos
interface Snap { d: string; tm: number; neg: number; score: number; sev: number; vel: number; conf: number }
interface RealAlert { at: string; day: string; score: number | null; sev: number | null; tm: number | null; neg: number | null; band: string | null; kind: string | null }
interface Sim { threshold: number; daysAbove: number; alertsMin: number; alertsMax: number; episodes: number; longestRun: number; runs: Array<{ from: string; to: string; days: number; peak: number }>; days: string[] }

const num = (v: unknown): number => (v == null ? 0 : Number(v));

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Simula el evaluador con episodios sobre valores diarios finales. */
export function simulate(days: Snap[], threshold: number, severityMin: number, cooldownHours: number, followupHours = cooldownHours): Sim {
  const isAbove = (s: Snap | undefined) => !!s && s.score >= threshold && s.sev >= severityMin;
  let open: { lastAlertDay: string } | null = null;
  let lastAlertAtH: number | null = null; // horas desde el inicio de la ventana
  let episodes = 0;
  const fired: string[] = [];
  const runs: Sim['runs'] = [];
  let run: { from: string; to: string; days: number; peak: number } | null = null;

  days.forEach((s, i) => {
    const above = isAbove(s);
    // Evaluación de la mañana (8:00): solo sirve para cerrar el episodio.
    if (open) {
      const morning = decideCrisisEpisode({
        above: false, // a las 8 a.m. el día en curso aún no acumula; el cierre mira AYER
        open,
        hoursSinceLastAlert: lastAlertAtH == null ? null : i * 24 + 8 - lastAlertAtH,
        cooldownHours,
        today: s.d,
        localHour: 8,
        lastClosedDayAbove: i > 0 ? isAbove(days[i - 1]) : null,
      });
      if (morning.action === 'close' && !above) open = null;
    }
    // Evaluación de la tarde (18:00) con el valor final del día.
    // `followupHours` solo sirve para ensayar una espera más larga del REAVISO
    // (episodio abierto); el primer aviso usa siempre la espera de la regla.
    const evening = decideCrisisEpisode({
      above,
      open,
      hoursSinceLastAlert: lastAlertAtH == null ? null : i * 24 + 18 - lastAlertAtH,
      cooldownHours: open ? followupHours : cooldownHours,
      today: s.d,
      localHour: 18,
      lastClosedDayAbove: i > 0 ? isAbove(days[i - 1]) : null,
    });
    if (evening.action === 'alert') {
      if (evening.kind === 'first') episodes += 1;
      open = { lastAlertDay: s.d };
      lastAlertAtH = i * 24 + 18;
      fired.push(s.d);
    }
    // Rachas de días seguidos sobre el umbral.
    if (above) {
      if (run && addDays(run.to, 1) === s.d) { run.to = s.d; run.days += 1; run.peak = Math.max(run.peak, s.score); }
      else { run = { from: s.d, to: s.d, days: 1, peak: s.score }; runs.push(run); }
    }
  });
  return {
    threshold,
    daysAbove: runs.reduce((n, r) => n + r.days, 0),
    alertsMin: fired.length,
    alertsMax: fired.length * Math.max(1, Math.floor(24 / Math.min(24, followupHours))),
    episodes,
    longestRun: runs.reduce((m, r) => Math.max(m, r.days), 0),
    runs,
    days: fired,
  };
}

/** Umbral sugerido del spec (A3): max(0.40, p90) con tope 0.55. */
export function suggestedThreshold(p90: number): number {
  return Math.min(SUGGEST_CAP, Math.max(SUGGEST_FLOOR, Math.round(p90 * 100) / 100));
}

// ---------------------------------------------------------------- carga
const client = createEcoMigrationClient();

async function main() {
  const slugList = SLUGS.map((s) => `'${s}'`).join(',');
  const agencies = (await client.query<{ id: string; slug: string; name: string; brandwatch_project_id: string | null }>(
    `SELECT id, slug, name, brandwatch_project_id FROM agencies WHERE slug IN (${slugList}) ORDER BY slug`,
  )).rows;

  // La cobertura necesita mirar antes de la ventana: se trae todo desde 60 días antes.
  const snaps = (await client.query<any>(
    `SELECT a.slug, to_char(s.date,'YYYY-MM-DD') AS d, s.total_mentions AS tm, s.negative_count AS neg,
            s.crisis_risk_score AS score, s.crisis_severity AS sev, s.crisis_velocity AS vel, s.crisis_confidence AS conf
       FROM daily_metric_snapshots s JOIN agencies a ON a.id = s.agency_id
      WHERE a.slug IN (${slugList}) AND s.date >= '${addDays(START, -60)}'::date AND s.date <= '${END}'::date
      ORDER BY a.slug, s.date`,
  )).rows;

  const rules = (await client.query<any>(
    `SELECT a.slug, r.id, r.is_active, r.config FROM alert_rules r JOIN agencies a ON a.id = r.agency_id
      WHERE a.slug IN (${slugList}) AND r.config->>'type' = 'crisis_threshold'`,
  )).rows;

  const history = (await client.query<any>(
    `SELECT a.slug, h.triggered_at AS at, h.notification_sent AS sent,
            h.details->>'trigger_day' AS day, h.details->>'crisis_risk_score' AS score,
            h.details->>'crisis_severity' AS sev, h.details->>'total_mentions' AS tm,
            h.details->>'negative_count' AS neg, h.details->>'band' AS band, h.details->>'kind' AS kind
       FROM alert_history h JOIN agencies a ON a.id = h.agency_id
       JOIN alert_rules r ON r.id = h.alert_rule_id
      WHERE a.slug IN (${slugList}) AND r.config->>'type' = 'crisis_threshold'
        AND (h.triggered_at AT TIME ZONE '${TZ}')::date >= '${START}'::date
      ORDER BY h.triggered_at`,
  )).rows;

  const episodesReal = (await client.query<any>(
    `SELECT a.slug, to_char(e.opened_day,'YYYY-MM-DD') AS opened_day, to_char(e.last_alert_day,'YYYY-MM-DD') AS last_alert_day,
            to_char(e.closed_day,'YYYY-MM-DD') AS closed_day, e.alerts_sent, e.peak_score, e.close_notified, e.first_headline
       FROM crisis_episodes e JOIN agencies a ON a.id = e.agency_id
      WHERE a.slug IN (${slugList}) ORDER BY e.opened_at`,
  )).rows;

  // Para A4: disparos por tipo de regla en toda la historia y reglas que existen.
  const byType = (await client.query<any>(
    `SELECT a.slug, COALESCE(r.config->>'type','(regla borrada)') AS tipo, count(*)::int AS disparos,
            count(*) FILTER (WHERE h.notification_sent)::int AS enviados,
            count(*) FILTER (WHERE (h.triggered_at AT TIME ZONE '${TZ}')::date >= '${START}'::date)::int AS en_ventana
       FROM alert_history h JOIN agencies a ON a.id = h.agency_id
       LEFT JOIN alert_rules r ON r.id = h.alert_rule_id
      GROUP BY 1, 2 ORDER BY 1, 2`,
  )).rows;
  const ruleTypes = (await client.query<any>(
    `SELECT a.slug, r.config->>'type' AS tipo, r.is_active, count(*)::int AS n
       FROM alert_rules r JOIN agencies a ON a.id = r.agency_id GROUP BY 1, 2, 3 ORDER BY 1, 2`,
  )).rows;

  const out: any = { generado: new Date().toISOString(), ventana: { desde: START, hasta: END, dias: DAYS }, formulaVigenteDesde: FORMULA_SINCE, agencias: {}, reglasPorTipo: ruleTypes, disparosPorTipo: byType };
  const lines: string[] = [];
  const p = (s = '') => lines.push(s);

  p(`# Backtest de avisos de crisis · ECO · ${START} → ${END} (${DAYS} días)`);
  p(`Generado ${out.generado}. Fórmula vigente desde ${FORMULA_SINCE}; valores diarios finales.`);

  for (const ag of agencies) {
    const all: Snap[] = snaps.filter((s: any) => s.slug === ag.slug).map((s: any) => ({
      d: s.d, tm: num(s.tm), neg: num(s.neg), score: num(s.score), sev: num(s.sev), vel: num(s.vel), conf: num(s.conf),
    }));
    // Cobertura: primer día con menciones en 4 de 7; último día con menciones si está archivada.
    const withData = all.filter((s) => s.tm > 0).map((s) => s.d);
    const has = new Set(withData);
    const covStart = withData.find((d) => [0, 1, 2, 3, 4, 5, 6].filter((k) => has.has(addDays(d, k))).length >= 4) ?? null;
    const archived = ag.brandwatch_project_id == null;
    const covEnd = archived ? (withData[withData.length - 1] ?? END) : END;
    const from = covStart && covStart > START ? covStart : START;
    const days = all.filter((s) => s.d >= from && s.d <= covEnd);

    const rule = rules.find((r: any) => r.slug === ag.slug);
    const severityMin = Number(rule?.config?.severity_min ?? 0);
    const cooldownH = Number(rule?.config?.cooldown_hours ?? 12);
    const currentMin = Number(rule?.config?.crisis_min ?? CURRENT);

    const scores = days.map((s) => s.score).sort((a, b) => a - b);
    const pct = { p50: r3(percentile(scores, 0.5)), p75: r3(percentile(scores, 0.75)), p90: r3(percentile(scores, 0.9)), p95: r3(percentile(scores, 0.95)), max: r3(scores[scores.length - 1] ?? NaN) };
    const tms = days.map((s) => s.tm).sort((a, b) => a - b);
    const negs = days.map((s) => s.neg).sort((a, b) => a - b);
    const vol = { mencionesP50: percentile(tms, 0.5), mencionesP90: percentile(tms, 0.9), negativasP50: percentile(negs, 0.5), negativasP90: percentile(negs, 0.9), negativasP95: percentile(negs, 0.95) };

    const sims = GRID.map((t) => simulate(days, t, severityMin, cooldownH));
    const suggested = suggestedThreshold(pct.p90);
    const simSuggested = GRID.includes(suggested) ? sims[GRID.indexOf(suggested)] : simulate(days, suggested, severityMin, cooldownH);

    const reals: RealAlert[] = history.filter((h: any) => h.slug === ag.slug && h.sent).map((h: any) => ({
      at: String(h.at), day: h.day ?? ymdPR(new Date(h.at)), score: h.score == null ? null : Number(h.score), sev: h.sev == null ? null : Number(h.sev),
      tm: h.tm == null ? null : Number(h.tm), neg: h.neg == null ? null : Number(h.neg), band: h.band ?? null, kind: h.kind ?? null,
    }));
    const realDays = [...new Set(reals.map((r) => r.day))].sort();
    const realNow = reals.filter((r) => r.day >= FORMULA_SINCE);
    const realNowDays = [...new Set(realNow.map((r) => r.day))].sort();
    const byDay = new Map(days.map((s) => [s.d, s]));
    const sim40 = sims[GRID.indexOf(CURRENT)];
    const sim40Set = new Set(sim40.days);

    // Días que parecen crisis y no avisaron: negativas >= p95 de la agencia, sin aviso real ni simulado a 0.40.
    const negP95 = Math.max(vol.negativasP95, 1);
    const quiet = days.filter((s) => s.neg >= negP95 && !sim40Set.has(s.d) && !realDays.includes(s.d)).map((s) => s.d);

    // Lista para etiquetar (A2).
    const labelDays = [...new Set([...realDays, ...sim40.days, ...quiet])].filter((d) => byDay.has(d)).sort();
    const list = labelDays.map((d) => {
      const s = byDay.get(d)!;
      const rs = reals.filter((r) => r.day === d);
      return {
        dia: d, score: s.score, severidad: s.sev, velocidad: s.vel, menciones: s.tm, negativas: s.neg,
        avisoReal: rs.length, scoreAlAvisar: rs.map((r) => r.score), formulaVigente: d >= FORMULA_SINCE,
        simulado040: sim40Set.has(d), simuladoSugerido: simSuggested.days.includes(d), picoSinAviso: quiet.includes(d),
      };
    });

    out.agencias[ag.slug] = {
      nombre: ag.name, archivada: archived, ventana: { desde: from, hasta: covEnd, dias: days.length },
      regla: { activa: rule?.is_active ?? null, crisis_min: currentMin, severity_min: severityMin, cooldown_hours: cooldownH },
      percentiles: pct, volumen: vol, simulacion: sims.map(({ runs, ...rest }) => ({ ...rest, rachas: runs })),
      umbralSugerido: suggested, simulacionSugerido: simSuggested,
      avisosReales: { enVentana: reals.length, diasDetonantes: realDays, conFormulaVigente: realNow.length, diasConFormulaVigente: realNowDays, detalle: reals },
      episodiosReales: episodesReal.filter((e: any) => e.slug === ag.slug),
      picosSinAviso: quiet, listaParaEtiquetar: list,
    };

    p();
    p(`## ${ag.slug} · ${ag.name}${archived ? ' (archivada)' : ''}`);
    p(`Ventana ${from} → ${covEnd} (${days.length} días). Regla: crisis_min ${currentMin}, severity_min ${severityMin}, espera ${cooldownH} h, ${rule?.is_active ? 'activa' : 'INACTIVA'}.`);
    p(`Valor diario: p50 ${pct.p50} · p75 ${pct.p75} · p90 ${pct.p90} · p95 ${pct.p95} · máx ${pct.max}. Menciones/día p50 ${vol.mencionesP50} (p90 ${vol.mencionesP90}); negativas/día p50 ${vol.negativasP50} (p95 ${vol.negativasP95}).`);
    p();
    p('| umbral | días sobre el umbral (= avisos mín.) | avisos máx. (2/día) | episodios | racha más larga |');
    p('|---|---|---|---|---|');
    for (const s of sims) p(`| ${s.threshold.toFixed(2)}${s.threshold === currentMin ? ' (actual)' : ''}${s.threshold === suggested ? ' (sugerido)' : ''} | ${s.daysAbove} | ${s.alertsMax} | ${s.episodes} | ${s.longestRun} |`);
    if (!GRID.includes(suggested)) p(`| ${suggested.toFixed(2)} (sugerido) | ${simSuggested.daysAbove} | ${simSuggested.alertsMax} | ${simSuggested.episodes} | ${simSuggested.longestRun} |`);
    p();
    p(`Umbral sugerido (max(0.40, p90), tope 0.55): **${suggested.toFixed(2)}**.`);
    p(`Avisos reales en la ventana: ${reals.length} en ${realDays.length} días; con la fórmula vigente (desde ${FORMULA_SINCE}): ${realNow.length} en ${realNowDays.length} días (${realNowDays.join(', ') || '—'}).`);
    const simNow = sim40.days.filter((d) => d >= FORMULA_SINCE);
    p(`Simulado a 0.40 desde ${FORMULA_SINCE}: ${simNow.length} días (${simNow.join(', ') || '—'}). Solo real: ${realNowDays.filter((d) => !sim40Set.has(d)).join(', ') || '—'}. Solo simulado: ${simNow.filter((d) => !realNowDays.includes(d)).join(', ') || '—'}.`);
    p(`Episodios reales (crisis_episodes): ${out.agencias[ag.slug].episodiosReales.length}.`);
    p();
    p('| día | valor final | sev. | vel. | menc. | neg. | aviso real (valor al avisar) | sim. 0.40 | sim. sugerido | pico sin aviso |');
    p('|---|---|---|---|---|---|---|---|---|---|');
    for (const l of list) p(`| ${l.dia} | ${l.score} | ${l.severidad} | ${l.velocidad} | ${l.menciones} | ${l.negativas} | ${l.avisoReal ? `${l.avisoReal} (${l.scoreAlAvisar.join(', ')})${l.formulaVigente ? '' : ' · fórmula anterior'}` : '—'} | ${l.simulado040 ? 'sí' : '—'} | ${l.simuladoSugerido ? 'sí' : '—'} | ${l.picoSinAviso ? 'sí' : '—'} |`);
  }

  // ---------------------------------------------------------- cruce con las etiquetas (A2/A3)
  const labelsPath = arg('etiquetas');
  if (labelsPath) {
    const labels = JSON.parse(readFileSync(labelsPath, 'utf8')).etiquetas as Record<string, Record<string, { etiqueta: string }>>;
    out.cruce = {};
    p();
    p('## Cruce con las etiquetas de A2');
    p('Días que avisan con cada umbral, según su etiqueta. «Merecidos sin aviso» = días etiquetados «si» que ese umbral no dispara.');
    for (const ag of agencies) {
      const a = out.agencias[ag.slug];
      const lab = labels[ag.slug] ?? {};
      const rule = a.regla;
      const days: Snap[] = snaps.filter((s: any) => s.slug === ag.slug && s.d >= a.ventana.desde && s.d <= a.ventana.hasta)
        .map((s: any) => ({ d: s.d, tm: num(s.tm), neg: num(s.neg), score: num(s.score), sev: num(s.sev), vel: num(s.vel), conf: num(s.conf) }));
      const yes = Object.keys(lab).filter((d) => lab[d].etiqueta === 'si');
      const grid = [...new Set([...GRID, a.umbralSugerido])].sort((x, y) => x - y);
      p();
      p(`### ${ag.slug}`);
      p('| umbral | días que avisan | merecía | repetición | no merecía | dudoso | sin etiqueta | merecidos sin aviso | avisos si el reaviso espera 48 h | ídem 72 h |');
      p('|---|---|---|---|---|---|---|---|---|---|');
      out.cruce[ag.slug] = [];
      for (const t of grid) {
        const sim = simulate(days, t, rule.severity_min, rule.cooldown_hours);
        const c = (k: string) => sim.days.filter((d) => lab[d]?.etiqueta === k).length;
        const none = sim.days.filter((d) => !lab[d]).length;
        const missed = yes.filter((d) => !sim.days.includes(d));
        const s48 = simulate(days, t, rule.severity_min, rule.cooldown_hours, 48);
        const s72 = simulate(days, t, rule.severity_min, rule.cooldown_hours, 72);
        const row = { umbral: t, avisan: sim.days.length, si: c('si'), repeticion: c('repeticion'), no: c('no'), dudoso: c('dudoso'), sinEtiqueta: none, merecidosSinAviso: missed, reaviso48h: s48.alertsMin, reaviso48hMerecidos: s48.days.filter((d) => lab[d]?.etiqueta === 'si').length, reaviso72h: s72.alertsMin, reaviso72hMerecidos: s72.days.filter((d) => lab[d]?.etiqueta === 'si').length };
        out.cruce[ag.slug].push(row);
        const tag = `${t.toFixed(2)}${t === rule.crisis_min ? ' (actual)' : ''}${t === a.umbralSugerido ? ' (sugerido)' : ''}`;
        p(`| ${tag} | ${row.avisan} | ${row.si} | ${row.repeticion} | ${row.no} | ${row.dudoso} | ${row.sinEtiqueta} | ${missed.length}${missed.length ? ` (${missed.join(', ')})` : ''} | ${row.reaviso48h} (${row.reaviso48hMerecidos} merecidos) | ${row.reaviso72h} (${row.reaviso72hMerecidos} merecidos) |`);
      }
    }
  }

  p();
  p('## Reglas por mención (para A4)');
  p('Reglas que existen por tipo: ' + (ruleTypes.map((r: any) => `${r.slug} ${r.tipo} ×${r.n}${r.is_active ? '' : ' (inactiva)'}`).join(' · ') || '—'));
  p('Disparos en alert_history (toda la historia / en la ventana): ' + (byType.map((r: any) => `${r.slug} ${r.tipo} ${r.disparos}/${r.en_ventana}`).join(' · ') || '—'));

  console.log(lines.join('\n'));
  const jsonPath = arg('json');
  if (jsonPath) { writeFileSync(jsonPath, JSON.stringify(out, null, 1)); console.error(`JSON: ${jsonPath}`); }

  // ------------------------------------------------------------ A2: menciones por día
  const dir = arg('menciones');
  if (dir) {
    mkdirSync(dir, { recursive: true });
    for (const ag of agencies) {
      for (const l of out.agencias[ag.slug].listaParaEtiquetar as Array<{ dia: string }>) {
        // Mismo universo que el snapshot: sin duplicados, pertinencia distinta de «baja», día de PR.
        const base = `FROM mentions WHERE agency_id = '${ag.id}' AND is_duplicate = false
            AND (nlp_pertinence IS NULL OR nlp_pertinence <> 'baja')
            AND (published_at AT TIME ZONE '${TZ}')::date = '${l.dia}'::date`;
        const cols = `left(coalesce(title,''),160) AS titulo, coalesce(nullif(domain,''), content_source_name) AS medio, page_type AS tipo,
            COALESCE(nlp_sentiment, bw_sentiment) AS tono, nlp_pertinence AS pert, left(coalesce(nlp_summary,''),260) AS resumen,
            (coalesce(likes,0)+coalesce(comments,0)+coalesce(shares,0)) AS interacciones, mention_kind AS clase`;
        const neg = (await client.query<any>(
          `SELECT ${cols} ${base} AND COALESCE(nlp_sentiment, bw_sentiment) IN ('negativo','negative')
            ORDER BY (page_type IN ('news','blog')) DESC, (coalesce(likes,0)+coalesce(comments,0)+coalesce(shares,0)) DESC LIMIT 40`,
        )).rows;
        const top = (await client.query<any>(
          `SELECT ${cols} ${base} ORDER BY (coalesce(likes,0)+coalesce(comments,0)+coalesce(shares,0)) DESC LIMIT 10`,
        )).rows;
        const mix = (await client.query<any>(
          `SELECT page_type AS tipo, COALESCE(nlp_sentiment, bw_sentiment) AS tono, count(*)::int AS n,
                  count(DISTINCT coalesce(nullif(domain,''), content_source_name))::int AS medios ${base} GROUP BY 1, 2 ORDER BY 3 DESC`,
        )).rows;
        writeFileSync(join(dir, `${ag.slug}-${l.dia}.json`), JSON.stringify({ agencia: ag.slug, ...l, reparto: mix, negativasLeidas: neg, masCompartidas: top }, null, 1));
      }
    }
    console.error(`Menciones por día en ${dir} (${client.count()} consultas en total)`);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
