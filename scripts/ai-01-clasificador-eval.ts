/**
 * AI-01 · P5.1 — ¿puede el clasificador de menciones correr en un modelo más
 * barato? Compara Haiku 5.5 y Sonnet 5.5 contra Opus 4.6 (el de producción)
 * sobre una muestra de menciones reales. Solo lee de producción; no escribe.
 *
 *   set -a && source .env && set +a
 *   node_modules/.bin/tsx scripts/ai-01-clasificador-eval.ts --dir=<carpeta FUERA del repo> \
 *     [--por-agencia=90] [--tope=20] [--solo-informe]
 *
 * La carpeta guarda la muestra (texto de menciones reales: no va al repo) y el
 * resultado de cada brazo, así que se puede cortar y reanudar sin pagar dos veces.
 *
 * Brazos:
 *   ref        Opus 4.6, prompt de producción. Es la referencia.
 *   ref2       Opus 4.6 otra vez sobre una parte: cuánto discrepa consigo mismo (el piso de ruido).
 *   haiku      Haiku 5.5, prompt de producción.
 *   haiku-2p   Haiku 5.5, prompt en dos partes (reglas cacheadas + mención).
 *   sonnet-2p  Sonnet 5.5, prompt en dos partes.
 *   opus55-2p  Opus 5.5, prompt en dos partes, esfuerzo bajo.
 * Y las tres variantes finales sobre el set etiquetado a mano de AAA
 * (scripts/eval/aaa-sentiment-golden.json), contra la etiqueta humana.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { AGENCY_NLP_CONTEXT, MUNICIPALITY_SLUGS, TOPIC_ROUTING_RULES, TOPIC_SLUGS_BY_AGENCY, TOPICS_BY_AGENCY } from '../packages/shared/src';
import { cachedText, createLlm, LlmBudgetError, UsageLedger, type LlmUsageRecord } from '../packages/shared/src/llm';
import {
  LEGACY_ROUTING_RULES, buildClassificationPrompt, buildClassificationPromptParts, buildClassifyTool, nlpEnumProblem, normalizeNlpResult,
  type BuildPromptInput, type NlpAnalysisV2,
} from '../infra/lambda/lib/classification-rubric';

const OPUS46 = 'us.anthropic.claude-opus-4-6-v1';
const SONNET55 = 'us.anthropic.claude-sonnet-5-5';
const OPUS55 = 'us.anthropic.claude-opus-5-5';
const HAIKU55 = 'us.anthropic.claude-haiku-5-5';
const AGENCIES = ['ddecpr', 'df', 'gobernadora'];
const NLP_TEXT_LIMIT = 8000;

const argOf = (name: string): string | undefined => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const DIR = argOf('dir');
if (!DIR) { console.error('Falta --dir=<carpeta fuera del repo>'); process.exit(1); }
if (path.resolve(DIR).startsWith(path.resolve(__dirname, '..'))) { console.error('--dir debe estar FUERA del repo (trae texto de menciones reales)'); process.exit(1); }
const PER_AGENCY = Number(argOf('por-agencia') ?? 90);
const BUDGET = Number(argOf('tope') ?? 20);
const REPORT_ONLY = process.argv.includes('--solo-informe');
fs.mkdirSync(DIR, { recursive: true });

interface Row {
  id: string; slug: string; agency_name: string; title: string | null; snippet: string | null; full_text: string | null;
  content_source_name: string | null; domain: string | null; author: string | null; published_at: string | null;
  bw_sentiment: string | null; nlp_sentiment: string | null; nlp_pertinence: string | null; estrato: string;
}
interface Outcome { ok: boolean; sentiment?: string; pertinence?: string; topic?: string | null; topics?: string[]; error?: string; inTok?: number; outTok?: number; cacheRead?: number; cost?: number | null }

// ---- Muestra ---------------------------------------------------------------------

const lambda = new LambdaClient({ region: 'us-east-1' });
async function query<T>(sql: string): Promise<T[]> {
  const out = await lambda.send(new InvokeCommand({ FunctionName: 'eco-migration', Payload: Buffer.from(JSON.stringify({ action: 'custom-query', query: sql })) }));
  const d = JSON.parse(Buffer.from(out.Payload ?? []).toString('utf8'));
  if (d.errorMessage) throw new Error(d.errorMessage);
  return JSON.parse(d.body).rows as T[];
}

async function loadSample(): Promise<Row[]> {
  const file = path.join(DIR!, 'muestra.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows: Row[] = [];
  const cols = `m.id, a.slug, a.name AS agency_name, m.title, m.snippet, left(m.full_text, ${NLP_TEXT_LIMIT + 1}) AS full_text,
    m.content_source_name, m.domain, m.author, m.published_at, m.bw_sentiment, m.nlp_sentiment, m.nlp_pertinence`;
  const base = (slug: string) => `FROM mentions m JOIN agencies a ON a.id = m.agency_id
    WHERE a.slug = '${slug}' AND m.processed_at >= now() - interval '21 days' AND m.nlp_sentiment IS NOT NULL
      AND m.is_duplicate IS NOT TRUE AND m.nlp_summary IS DISTINCT FROM 'Error en análisis NLP'`;
  // Dos tercios al azar (la mezcla real) y un tercio de refuerzo con negativos y positivos, que son los menos y los que más importan.
  const random = Math.round((PER_AGENCY * 2) / 3);
  const boost = Math.round((PER_AGENCY - random) / 2);
  for (const slug of AGENCIES) {
    const r = await query<Row>(`SELECT ${cols}, 'azar' AS estrato ${base(slug)} ORDER BY md5(m.id::text || 'ai01') LIMIT ${random}`);
    const seen = new Set(r.map((x) => x.id));
    rows.push(...r);
    for (const s of ['negativo', 'positivo']) {
      const extra = await query<Row>(`SELECT ${cols}, 'refuerzo' AS estrato ${base(slug)} AND m.nlp_sentiment = '${s}' ORDER BY md5(m.id::text || 'ai01b') LIMIT ${boost + random}`);
      rows.push(...extra.filter((x) => !seen.has(x.id)).slice(0, boost));
    }
  }
  fs.writeFileSync(file, JSON.stringify(rows));
  return rows;
}

// ---- Clasificación -----------------------------------------------------------------

const ledger = new UsageLedger(BUDGET);
let lastRecord: LlmUsageRecord | null = null;
const llm = createLlm(new BedrockRuntimeClient({ region: 'us-east-1' }), { onUsage: (r) => { lastRecord = r; ledger.add(r); }, warn: () => {} });
const tool = buildClassifyTool('legacy');

function promptInput(row: Row): BuildPromptInput {
  const routingRules = TOPIC_ROUTING_RULES[row.slug] ?? LEGACY_ROUTING_RULES;
  return {
    mention: {
      title: row.title, snippet: row.snippet, contentSourceName: row.content_source_name, domain: row.domain,
      author: row.author, date: row.published_at, sentiment: row.bw_sentiment,
    },
    agency: { slug: row.slug, name: row.agency_name },
    fullText: row.full_text,
    textLimit: NLP_TEXT_LIMIT,
    catalog: { agencyTopics: TOPICS_BY_AGENCY[row.slug] ?? [], agencyContext: AGENCY_NLP_CONTEXT[row.slug], routingRules },
    rubric: 'legacy',
    kind: null,
  };
}

interface Arm { name: string; model: string; split: boolean; subset?: number }
const ARMS: Arm[] = [
  { name: 'ref', model: OPUS46, split: false },
  { name: 'ref2', model: OPUS46, split: false, subset: 60 },
  { name: 'haiku', model: HAIKU55, split: false },
  { name: 'haiku-2p', model: HAIKU55, split: true },
  { name: 'sonnet-2p', model: SONNET55, split: true },
  { name: 'opus55-2p', model: OPUS55, split: true },
];

async function classify(arm: Arm, row: Row): Promise<Outcome> {
  const input = promptInput(row);
  const legacyModel = arm.model === OPUS46;
  try {
    const parts = arm.split ? buildClassificationPromptParts(input) : null;
    const res = await llm.create({
      task: `eval.clasificador.${arm.name}`,
      model: arm.model,
      // Opus 4.6 va exactamente como en producción. Los 5.x razonan dentro de max_tokens: más margen y esfuerzo bajo.
      maxTokens: legacyModel ? 1024 : 4000,
      ...(legacyModel ? { temperature: 0.1 } : { effort: 'low' as const }),
      ...(parts ? { system: [cachedText(parts.system)] } : {}),
      messages: [{ role: 'user', content: parts ? parts.user : buildClassificationPrompt(input) }],
      tools: [tool],
      forceTool: 'classify_mention',
    });
    const usage = { inTok: res.usage.inputNew + res.usage.cacheRead + res.usage.cacheWrite5m, outTok: res.usage.output, cacheRead: res.usage.cacheRead, cost: res.costUsd };
    const block = res.content.find((b) => b.type === 'tool_use') as { input?: unknown } | undefined;
    if (!block?.input) return { ok: false, error: `sin herramienta (${res.stopReason})`, ...usage };
    const problem = nlpEnumProblem(block.input);
    if (problem) return { ok: false, error: problem, ...usage };
    const nlp: NlpAnalysisV2 = normalizeNlpResult(block.input as never, { validTopics: TOPIC_SLUGS_BY_AGENCY[row.slug] ?? [], validMunicipalities: MUNICIPALITY_SLUGS, rubric: 'legacy' });
    const sorted = [...nlp.topics].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
    return { ok: true, sentiment: nlp.sentiment, pertinence: nlp.pertinence, topic: sorted[0]?.topic_slug ?? null, topics: sorted.map((t) => t.topic_slug), ...usage };
  } catch (err) {
    if (err instanceof LlmBudgetError) throw err;
    void lastRecord;
    return { ok: false, error: (err as Error).message.slice(0, 200) };
  }
}

async function runArm(arm: Arm, rows: Row[], fileTag = ''): Promise<Record<string, Outcome>> {
  const file = path.join(DIR!, `brazo-${arm.name}${fileTag}.json`);
  const done: Record<string, Outcome> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (REPORT_ONLY) return done;
  const todo = (arm.subset ? rows.slice(0, arm.subset) : rows).filter((r) => !done[r.id]?.ok);
  let i = 0;
  let stop: unknown = null;
  const worker = async () => {
    while (i < todo.length && !stop) {
      const row = todo[i++];
      try {
        done[row.id] = await classify(arm, row);
      } catch (err) { stop = err; }
      if (i % 20 === 0) fs.writeFileSync(file, JSON.stringify(done));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  fs.writeFileSync(file, JSON.stringify(done));
  const snap = ledger.snapshot();
  console.log(`  ${arm.name}${fileTag}: ${Object.values(done).filter((o) => o.ok).length}/${arm.subset ?? rows.length} ok · gasto acumulado $${(snap.costUsd ?? 0).toFixed(2)}`);
  if (stop) throw stop;
  return done;
}

// ---- Informe -----------------------------------------------------------------------

const pct = (a: number, b: number) => (b === 0 ? '—' : `${((100 * a) / b).toFixed(1)} %`);

function agreement(ref: Record<string, Outcome>, arm: Record<string, Outcome>, ids: string[]) {
  let n = 0, s = 0, p = 0, t = 0, tAny = 0, fail = 0;
  const flips: Record<string, number> = {};
  for (const id of ids) {
    const a = ref[id]; const b = arm[id];
    if (!a?.ok || !b) continue;
    if (!b.ok) { fail++; continue; }
    n++;
    if (a.sentiment === b.sentiment) s++; else flips[`${a.sentiment}→${b.sentiment}`] = (flips[`${a.sentiment}→${b.sentiment}`] ?? 0) + 1;
    if (a.pertinence === b.pertinence) p++;
    if ((a.topic ?? null) === (b.topic ?? null)) t++;
    if ((a.topic ?? null) === (b.topic ?? null) || (!!b.topic && (a.topics ?? []).includes(b.topic)) || (!!a.topic && (b.topics ?? []).includes(a.topic))) tAny++;
  }
  return { n, fail, sentiment: pct(s, n), pertinence: pct(p, n), topic: pct(t, n), topicAny: pct(tAny, n), flips };
}

function costLine(arm: Record<string, Outcome>) {
  const ok = Object.values(arm).filter((o) => o.ok && o.cost != null);
  const sum = (f: (o: Outcome) => number) => ok.reduce((x, o) => x + f(o), 0);
  const n = ok.length || 1;
  return {
    porMencion: `$${(sum((o) => o.cost ?? 0) / n).toFixed(4)}`,
    entrada: Math.round(sum((o) => o.inTok ?? 0) / n),
    salida: Math.round(sum((o) => o.outTok ?? 0) / n),
    leidoDeCache: pct(sum((o) => o.cacheRead ?? 0), sum((o) => o.inTok ?? 0)),
  };
}

async function main(): Promise<void> {
  const rows = await loadSample();
  console.log(`Muestra: ${rows.length} menciones (${AGENCIES.map((a) => `${a} ${rows.filter((r) => r.slug === a).length}`).join(', ')}); al azar ${rows.filter((r) => r.estrato === 'azar').length}`);

  // El prompt en dos partes cachea por agencia: se ordena por agencia para que el prefijo se repita.
  const ordered = [...rows].sort((a, b) => a.slug.localeCompare(b.slug));
  const results: Record<string, Record<string, Outcome>> = {};
  try {
    for (const arm of ARMS) results[arm.name] = await runArm(arm, arm.subset ? rows : ordered);
  } catch (err) {
    if (!(err instanceof LlmBudgetError)) throw err;
    console.error(`\nCORTADO por el tope de $${BUDGET}: ${err.message}. Lo hecho queda guardado; el informe es parcial.`);
  }

  const all = rows.map((r) => r.id);
  const random = rows.filter((r) => r.estrato === 'azar').map((r) => r.id);
  const report: Record<string, unknown> = { muestra: rows.length, alAzar: random.length, brazos: {} };
  console.log('\nAcuerdo con Opus 4.6 (referencia)');
  for (const arm of ARMS.slice(1)) {
    const r = results[arm.name]; if (!r) continue;
    const todo = agreement(results.ref, r, all);
    const azar = agreement(results.ref, r, random);
    const cost = costLine(r);
    (report.brazos as Record<string, unknown>)[arm.name] = { todo, azar, costo: cost };
    console.log(`  ${arm.name.padEnd(10)} n=${todo.n} fallas=${todo.fail} · sentimiento ${todo.sentiment} · pertinencia ${todo.pertinence} · tópico principal ${todo.topic} (entre los 3: ${todo.topicAny}) · ${cost.porMencion}/mención · caché ${cost.leidoDeCache}`);
    console.log(`  ${''.padEnd(10)} solo al azar (n=${azar.n}): sentimiento ${azar.sentiment} · pertinencia ${azar.pertinence} · tópico ${azar.topic} · cambios ${JSON.stringify(todo.flips)}`);
  }
  if (results.ref) {
    const cost = costLine(results.ref);
    (report.brazos as Record<string, unknown>).ref = { costo: cost };
    console.log(`  ref        ${cost.porMencion}/mención · ${cost.entrada} tokens de entrada, ${cost.salida} de salida`);
    // Contra lo guardado en producción (clasificado en su día, quizá sin el texto completo del artículo).
    let n = 0, s = 0;
    for (const row of rows) { const o = results.ref[row.id]; if (o?.ok) { n++; if (o.sentiment === row.nlp_sentiment) s++; } }
    report.refContraGuardado = pct(s, n);
    console.log(`  ref contra lo guardado en producción: sentimiento ${pct(s, n)} (n=${n})`);
  }

  // Set etiquetado a mano (AAA, solo sentimiento).
  const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'eval', 'aaa-sentiment-golden.json'), 'utf8')).items as Array<{ id: string; agency: string; agencyName: string; fecha: string; domain: string; titulo: string; snippet: string; bw_sentiment: string; label: string }>;
  const goldRows: Row[] = golden.map((g) => ({
    id: `gold-${g.id}`, slug: g.agency, agency_name: g.agencyName, title: g.titulo, snippet: g.snippet, full_text: null, content_source_name: null,
    domain: g.domain, author: null, published_at: g.fecha, bw_sentiment: g.bw_sentiment, nlp_sentiment: g.label, nlp_pertinence: null, estrato: 'oro',
  }));
  console.log(`\nSet etiquetado a mano (AAA, ${goldRows.length} casos): aciertos de sentimiento`);
  const gold: Record<string, string> = {};
  try {
    for (const arm of [ARMS[0], ARMS[3], ARMS[4], ARMS[5]]) {
      const r = await runArm({ ...arm, subset: undefined }, goldRows, '-oro');
      const ok = goldRows.filter((g) => r[g.id]?.ok);
      gold[arm.name] = `${ok.filter((g) => r[g.id].sentiment === g.nlp_sentiment).length} de ${ok.length}`;
      console.log(`  ${arm.name.padEnd(10)} ${gold[arm.name]}`);
    }
  } catch (err) {
    if (!(err instanceof LlmBudgetError)) throw err;
    console.error(`CORTADO por el tope: ${err.message}`);
  }
  report.setEtiquetado = gold;
  report.gasto = ledger.snapshot();
  fs.writeFileSync(path.join(DIR!, 'informe.json'), JSON.stringify(report, null, 2));
  console.log(`\nGasto de esta corrida: $${(ledger.snapshot().costUsd ?? 0).toFixed(2)} en ${ledger.snapshot().calls} llamadas. Informe: ${path.join(DIR!, 'informe.json')}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
