/**
 * INT-01 · Vista previa del Diario con asuntos abiertos y nivel sostenido,
 * SIN desplegar el lambda y SIN enviar nada.
 *
 * Corre en local el mismo camino del lambda de correos (`buildDailyComposerInput`
 * → `compose('daily')` → `renderDailyReportHtml`) con datos reales leídos por
 * eco-migration (custom-query, solo SELECT) y con Bedrock. Sirve para ver el
 * correo de una fecha pasada (el caso de DF del 24-oct) y para repetirlo varias
 * veces y medir qué dice el texto.
 *
 * Uso (desde la raíz del repo):
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/int-01-preview-daily.ts df 2026-10-23 --runs=5 --out=<carpeta>
 *
 * En un worktree, `node_modules/@eco/*` apunta a OTRO checkout y el script
 * correría con su código. Ahí hay que pasar `--tsconfig` con un tsconfig local
 * (p. ej. `scripts/tsconfig.worktree.json`, que está en `.git/info/exclude`)
 * cuyo `paths` lleve `@eco/shared`, `@eco/shared/src/*` y `@eco/database` a
 * `packages/<paquete>/src` de ese árbol.
 *
 * Argumentos: slug, último día cerrado del correo (el que se envió al día
 * siguiente), `--runs` corridas del motor (default 1), `--out` carpeta donde
 * deja `<slug>-<día>-rN.html` y `.json` (composición completa; lleva texto de
 * menciones: no versionar).
 *
 * Con `--weekly` compone el SEMANAL de los 7 días que terminan en esa fecha
 * (perfil `weekly`, mismo `buildWeeklyComposerInput` del lambda). Del semanal
 * solo se imprime el texto y se guarda el `.json`: no arma el HTML.
 *
 * Diferencias con el correo real: no lleva la foto de la nota ni pasa por la
 * composición guardada, y los indicadores son solo Riesgo de crisis y
 * Sentimiento neto.
 *
 * Primera plana (dic 2026): imprime también la bajada, el contexto, la
 * atención, los asuntos (alineados con la tabla) y los días pico, y lo que
 * hizo cada etapa (defectos del QA, red de seguridad, verificador, residuales).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import {
  AGENCY_SHORT_LABEL, addDaysYmd, buildDailyMethodologyNote, buildSentimentReport, compose, directionLevelDefects, enforceLevelRules,
  FACT_MIN_DELTA_BASE, findCalming, findProseFigures, formatDelta, formatLongDay, formatMetric, formatPeriodLabel, formatShortDay,
  loadMetricsForWindow, renderDailyReportHtml, type ComposeResult, type DailyReportRenderData, type EditorialText, type WindowMetrics,
} from '@eco/shared';
import { createBedrockComposerLlm } from '@eco/shared/src/composer/bedrock-llm';
import { buildDailyComposerInput, draftToDailyText, toEditorialText } from '../infra/lambda/weekly-report/daily-composer';
import { buildWeeklyComposerInput, draftToWeeklyText, type WeeklyIndicator } from '../infra/lambda/weekly-report/weekly-composer';
import { createEcoMigrationClient, type ReadOnlyClient } from './lib/eco-migration-client';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

function minBaseDelta(cur: number, prev: number) {
  return prev >= FACT_MIN_DELTA_BASE
    ? formatDelta(cur, prev, { kind: 'percent', decimals: 0 })
    : formatDelta(cur, prev, { kind: 'absolute', decimals: 0 });
}

/** Texto del correo tal como salió del motor, con lo que hizo cada etapa (para leerlo contra las reglas). */
function printComposition(res: ComposeResult, text: { headline: string; paragraph: string; highlights: string[]; insights: { negative: string[]; neutral: string[]; positive: string[] }; comparison?: string[] }, editorial: EditorialText | null, issueNames: string[]) {
  const c = res.composition;
  console.log('TITULAR:', text.headline);
  console.log('BAJADA:', editorial?.deck ?? '(vacío)');
  console.log('PÁRRAFO:', text.paragraph);
  console.log('CONTEXTO:', editorial?.context ?? '(vacío)');
  console.log('VIÑETAS:');
  for (const h of text.highlights) console.log('  ·', h);
  console.log('INSIGHTS:');
  for (const k of ['negative', 'neutral', 'positive'] as const) for (const x of text.insights[k]) console.log(`  [${k}]`, x);
  if (text.comparison) { console.log('QUÉ CAMBIÓ:'); for (const x of text.comparison) console.log('  ·', x); }
  console.log('ATENCIÓN:', editorial?.attention ?? '(vacío)');
  console.log('ASUNTOS:');
  issueNames.forEach((name, i) => console.log(`  ${i + 1}. [${name}] →`, editorial?.issueTitles?.[i] ?? '(sin texto: va el nombre del asunto)'));
  if (!issueNames.length) console.log('  (sin asuntos abiertos)');
  console.log('DÍAS PICO:');
  for (const p of editorial?.peaks ?? []) console.log('  ·', p);
  if (!(editorial?.peaks ?? []).length) console.log('  (ninguno)');
  console.log('— motor —');
  console.log('  puntos pendientes del analista:', JSON.stringify((c.findings?.open_points ?? []).map((p) => p.what)));
  console.log('  defectos QA agente:', JSON.stringify((c.qa?.agent ?? []).map((d) => `${d.where} · ${d.type} · ${d.quote}`)));
  console.log('  defectos QA código:', JSON.stringify((c.qa?.code ?? []).map((d) => `${d.where} · ${d.type} · ${d.quote}`)));
  console.log('  corrector:', c.correctorRan);
  for (const l of c.safetyNetLog ?? []) console.log(`  red: ${l.action} · ${l.where} · ${JSON.stringify(l.text).slice(0, 220)} · ${(l.reasons ?? []).map((r) => `${r.type}: ${r.quote}`).join(' | ').slice(0, 260)}`);
  console.log('  verificador:', c.verifier ? `${c.verifier.findings.length} hallazgos, ${c.verifier.unapplied.length} sin aplicar` : 'no corrió');
  console.log('  residuales duros:', JSON.stringify(c.residualCodeProblems));
  console.log('  avisos:', JSON.stringify((c.warnings ?? []).map((d) => `${d.where} · ${d.type} · ${d.quote}`)));
  if (c.errors?.length) console.log('  errores:', JSON.stringify(c.errors));
  // Lo que más importa de «Primera plana»: que la prosa no lleve conteos ni volumetría.
  const prose = [text.headline, editorial?.deck, text.paragraph, editorial?.context, ...text.highlights, ...text.insights.negative, ...text.insights.neutral, ...text.insights.positive, editorial?.attention, ...(editorial?.issueTitles ?? []), ...(editorial?.peaks ?? [])];
  const figures = prose.flatMap((x) => (x ? findProseFigures(x) : []));
  const digits = prose.filter((x): x is string => !!x && /\d/.test(x.replace(/<[^>]+>/g, '')));
  console.log('  cifras en la prosa (detector):', JSON.stringify(figures));
  console.log('  bloques con algún dígito (para leerlos a mano):', JSON.stringify(digits.map((x) => x.replace(/<[^>]+>/g, '').slice(0, 160))));
}

/** Indicadores del semanal tal como los pinta el correo (mismos formatos que `weeklyIndicators` del lambda). */
function previewIndicators(cur: WindowMetrics, prev: WindowMetrics): WeeklyIndicator[] {
  const pts = (a: number | null | undefined, b: number | null | undefined) => formatDelta(a != null ? a * 100 : null, b != null ? b * 100 : null, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true });
  return [
    { key: 'crisis', label: 'Riesgo de crisis', cur: formatMetric('crisis', cur.crisisRiskScore).value, prev: formatMetric('crisis', prev.crisisRiskScore).value, delta: pts(cur.crisisRiskScore, prev.crisisRiskScore) },
    { key: 'nss', label: 'Sentimiento neto', cur: formatMetric('nss', cur.nss).value, prev: formatMetric('nss', prev.nss).value, delta: formatDelta(cur.nss, prev.nss, { kind: 'absolute', decimals: 1 }) },
    { key: 'bhi', label: 'Salud de marca', cur: formatMetric('bhi', cur.brandHealthIndex).value, prev: formatMetric('bhi', prev.brandHealthIndex).value, delta: null },
    { key: 'polarization', label: 'Polarización', cur: formatMetric('polarization', cur.polarizationIndex).value, prev: formatMetric('polarization', prev.polarizationIndex).value, delta: formatDelta(cur.polarizationIndex, prev.polarizationIndex, { kind: 'absolute', decimals: 0, suffix: ' pts' }) },
  ];
}

/** Conteo completo por tópico principal (mismo SQL que `loadTopicCounts` del lambda). */
async function previewTopicCounts(client: ReadOnlyClient, agencyId: string, startYmd: string, endYmd: string) {
  const r = await client.query<{ topic: string; total: number; negative: number }>(
    `SELECT t.name AS topic, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE pt.sentiment = 'negativo')::int AS negative
       FROM (
         SELECT m.id, COALESCE(m.nlp_sentiment, m.bw_sentiment) AS sentiment,
                (SELECT topic_id FROM mention_topics WHERE mention_id = m.id ORDER BY confidence DESC NULLS LAST, topic_id ASC LIMIT 1) AS topic_id
           FROM mentions m
          WHERE m.agency_id = $1 AND m.is_duplicate = false
            AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date >= $2::date
            AND (m.published_at AT TIME ZONE 'America/Puerto_Rico')::date <= $3::date
       ) pt
       JOIN topics t ON t.id = pt.topic_id
      GROUP BY t.name
      ORDER BY total DESC`,
    [agencyId, startYmd, endYmd],
  );
  return r.rows.map((x) => ({ topic: x.topic, total: Number(x.total), negative: Number(x.negative) }));
}

/** Semanal: solo el texto del motor (sin HTML). */
async function previewWeekly(client: ReadOnlyClient, agency: { id: string; slug: string; name: string; shortName: string }, w: { startYmd: string; endYmd: string; prevStartYmd: string; prevEndYmd: string }, runs: number, out: string | undefined) {
  const prevPrevEnd = addDaysYmd(w.prevStartYmd, -1);
  const [curReport, prevReport, winCur, winPrev, topics, prevTopics] = await Promise.all([
    buildSentimentReport(client, agency.id, w.startYmd, w.endYmd, w.prevStartYmd, w.prevEndYmd),
    buildSentimentReport(client, agency.id, w.prevStartYmd, w.prevEndYmd, addDaysYmd(prevPrevEnd, -6), prevPrevEnd),
    loadMetricsForWindow(client, agency.id, w.startYmd, w.endYmd),
    loadMetricsForWindow(client, agency.id, w.prevStartYmd, w.prevEndYmd),
    previewTopicCounts(client, agency.id, w.startYmd, w.endYmd),
    previewTopicCounts(client, agency.id, w.prevStartYmd, w.prevEndYmd),
  ]);
  const fresh = await buildWeeklyComposerInput(client as any, agency, w, { curReport, prevReport, indicators: previewIndicators(winCur, winPrev), topics, prevTopics });
  const it = fresh.interpretation;
  console.log(`\n${agency.slug} · SEMANAL del ${w.startYmd} al ${w.endYmd} (previa ${w.prevStartYmd} a ${w.prevEndYmd}) · ${client.count()} consultas`);
  if (it.errors.length) console.log('  cargas fallidas:', it.errors);
  const names = (it.openIssues?.issues ?? []).map((i) => i.name);
  const llm = createBedrockComposerLlm(new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' }));
  for (let r = 1; r <= runs; r++) {
    const res = await compose('weekly', fresh.input, { llm, dryRun: true });
    const text = draftToWeeklyText(res.final);
    console.log(`\n— corrida ${r} · ${res.composition.stageSeconds?.total}s · degradado: ${res.composition.degraded} —`);
    printComposition(res, text, toEditorialText(text.editorial, res.composition.facts, it.openIssues), names);
    if (out) writeFileSync(join(out, `${agency.slug}-${w.endYmd}-semanal-r${r}.json`), JSON.stringify(res.composition, null, 1));
  }
}

async function main() {
  const [slug, endYmd] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!slug || !/^\d{4}-\d{2}-\d{2}$/.test(endYmd ?? '')) {
    console.error('Uso: tsx scripts/int-01-preview-daily.ts <slug> <YYYY-MM-DD> [--runs=N] [--out=carpeta] [--weekly]');
    process.exit(2);
  }
  const runs = Math.max(1, Number(arg('runs') ?? 1));
  const out = arg('out');
  if (out) mkdirSync(out, { recursive: true });

  const client = createEcoMigrationClient();
  const ag = (await client.query<{ id: string; slug: string; name: string }>('SELECT id, slug, name FROM agencies WHERE slug = $1', [slug])).rows[0];
  if (!ag) throw new Error(`Agencia desconocida: ${slug}`);
  const short = AGENCY_SHORT_LABEL[slug] ?? slug.toUpperCase();
  const agency = { id: ag.id, slug: ag.slug, name: ag.name, shortName: short };
  const w = { startYmd: addDaysYmd(endYmd, -6), endYmd, prevStartYmd: addDaysYmd(endYmd, -13), prevEndYmd: addDaysYmd(endYmd, -7) };
  if (process.argv.includes('--weekly')) return previewWeekly(client, agency, w, runs, out);

  const [report, winCur, winPrev] = await Promise.all([
    buildSentimentReport(client, agency.id, w.startYmd, w.endYmd, w.prevStartYmd, w.prevEndYmd),
    loadMetricsForWindow(client, agency.id, w.startYmd, w.endYmd),
    loadMetricsForWindow(client, agency.id, w.prevStartYmd, w.prevEndYmd),
  ]);
  const fresh = await buildDailyComposerInput(client as any, agency, w, report);
  const it = fresh.interpretation;
  console.log(`\n${slug} · correo del ${addDaysYmd(endYmd, 1)} (ventana ${w.startYmd} a ${endYmd}) · ${client.count()} consultas`);
  if (it.errors.length) console.log('  cargas fallidas:', it.errors);
  const lv = it.sustainedLevel;
  if (lv) console.log(`  nivel: 14 d ${lv.d14.negPct}% neg, NSS ${lv.d14.nss} · 28 d ${lv.d28.negPct}% neg, NSS ${lv.d28.nss} · sostenido: ${lv.sustained}`);
  for (const i of it.openIssues?.issues ?? []) {
    console.log(`  asunto: ${i.name} · ${i.daysOpen} días · ${i.stage} ${i.week}/${i.prevWeek} · ${i.negPct}% neg · ${i.voice ? `${i.voice.label} ${i.voice.sharePct}%` : 'sin voz dominante'}`);
  }

  const llm = createBedrockComposerLlm(new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' }));
  const summary: Array<Record<string, unknown>> = [];
  for (let r = 1; r <= runs; r++) {
    const res = await compose('daily', fresh.input, { llm, dryRun: true });
    const c = res.composition;
    const text = draftToDailyText(res.final);
    // El Diario es editorial: de la regla de nivel solo queda «no se calma».
    const levelCtx = { facts: c.facts, sustained: lv?.sustained, editorial: true };
    const chosenRaw = (c.draft2Raw ?? c.draft1Raw) as any;
    // Lo enviado es el borrador elegido tras la red de nivel (como en `compose`).
    const sentRaw = chosenRaw ? enforceLevelRules(chosenRaw, levelCtx).draft : null;
    const left = sentRaw ? directionLevelDefects(sentRaw, levelCtx) : [];
    const editorial = toEditorialText(text.editorial, c.facts, it.openIssues);
    const all = [
      text.headline, editorial?.deck, text.paragraph, editorial?.context, ...text.highlights,
      ...text.insights.negative, ...text.insights.neutral, ...text.insights.positive,
      editorial?.attention, ...(editorial?.issueTitles ?? []), ...(editorial?.peaks ?? []),
    ].filter(Boolean).join(' \n ');
    const row = {
      corrida: r,
      degradado: c.degraded,
      segundos: c.stageSeconds?.total,
      corrector: c.correctorRan,
      'avisos de nivel (1er borrador)': (c.qa?.code ?? []).filter((d: any) => /nivel/.test(d.type)).length,
      'avisos de nivel (enviado)': left.length,
      'frases de calma': findCalming(all).join(', ') || '—',
      'cita el nivel': /\b(14|28) días\b/.test(all),
      'cita días abierto': sentRaw ? /issue_\d_days_open/.test(JSON.stringify(sentRaw)) : false,
      'red de seguridad': (c.safetyNetLog ?? []).length,
    };
    summary.push(row);
    console.log(`\n— corrida ${r} —`);
    printComposition(res, text, editorial, (it.openIssues?.issues ?? []).map((i) => i.name));
    if (left.length) console.log('  avisos de nivel sin resolver:', JSON.stringify(left));

    if (out) {
      const renderData: DailyReportRenderData = {
        agencyName: agency.name, agencyShortName: short, agencyKicker: `${short} · ${agency.name}`,
        periodLabel: formatPeriodLabel(w.startYmd, endYmd),
        updatedAtLabel: `${formatShortDay(addDaysYmd(endYmd, 1))}, vista previa`,
        totals: report.totals, deltaVsPrev: report.deltaVsPrev,
        deltaDisplay: {
          negative: minBaseDelta(winCur.totals.negative, winPrev.totals.negative),
          neutral: minBaseDelta(winCur.totals.neutral, winPrev.totals.neutral),
          positive: minBaseDelta(winCur.totals.positive, winPrev.totals.positive),
        },
        dailySeries: report.dailySeries, topicsTable: report.topicsTable,
        insights: text.insights,
        dailySummary: { label: `Resumen del día · ${formatShortDay(endYmd)}`, headline: text.headline, paragraph: text.paragraph, highlights: text.highlights },
        metrics: {
          crisis: {
            display: formatMetric('crisis', winCur.crisisRiskScore),
            delta: formatDelta(winCur.crisisRiskScore != null ? winCur.crisisRiskScore * 100 : null, winPrev.crisisRiskScore != null ? winPrev.crisisRiskScore * 100 : null, { kind: 'absolute', decimals: 0, suffix: ' pts', invert: true }),
          },
          bhi: { display: formatMetric('bhi', winCur.brandHealthIndex) },
          nss: { display: formatMetric('nss', winCur.nss), delta: formatDelta(winCur.nss, winPrev.nss, { kind: 'absolute', decimals: 1 }) },
        },
        overviewUrl: `https://citizenecho.com/overview?agency=${slug}`,
        interpretation: {
          insightsWindowLabel: 'últimos 7 días',
          methodologyNote: buildDailyMethodologyNote({ periodLabel: formatPeriodLabel(w.startYmd, endYmd), dayLabel: formatLongDay(endYmd), minDeltaBase: FACT_MIN_DELTA_BASE }),
          sustainedLevel: it.sustainedLevel,
          openIssues: it.openIssues,
          ...(editorial ? { editorial } : {}),
        },
      };
      const base = join(out, `${slug}-${endYmd}-r${r}`);
      writeFileSync(`${base}.html`, renderDailyReportHtml(renderData));
      writeFileSync(`${base}.json`, JSON.stringify(c, null, 1));
    }
  }
  console.log('\nResumen');
  console.table(summary);
}

main().catch((e) => { console.error(e); process.exit(1); });
