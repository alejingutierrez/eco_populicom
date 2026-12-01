/**
 * INT-02 (cierre) — arma la muestra para revisión humana. SOLO LECTURA sobre
 * producción; escribe archivos locales FUERA del repositorio (traen texto de
 * menciones reales, con nombres de usuarios).
 *
 * Entran los Diarios programados del rango y los Semanales de un viernes.
 * Deja en `--out`:
 *
 *   para-revisar/muestra-int-02.xlsx   una fila por bloque de texto; quien revisa marca sí / no, tipo y comentario
 *   para-revisar/correos/correo-NN.html el correo tal como se envió y, debajo, los hechos y las menciones que tuvo el motor
 *   _interno/clave.json                 qué correo es cada número (no se entrega)
 *   _interno/muestra.json               las filas de la hoja
 *   _interno/juez/correo-NN.json        veredicto del juez automático (solo con --juez)
 *
 * La hoja no dice qué corrigió el motor ni qué marcó el revisor por modelo:
 * se lee a ciegas. El número de correo no sigue ni la fecha ni la agencia.
 *
 * Uso:
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/int-02-muestra-revision.ts --out=$HOME/Downloads/int-02-muestra \
 *     [--from=2026-11-24 --to=2026-12-02 --semanal=2026-11-27] [--juez] [--cache=<archivo.json>]
 *
 * `--juez` hace una llamada a Sonnet por correo (el juez del arnés de
 * paridad, `JUDGE_SCHEMA`) y guarda su veredicto aparte, para comparar juez
 * contra persona cuando la hoja vuelva llena (PRD-02).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { COMPOSER_MODEL_SONNET, JUDGE_SCHEMA, factsBlock, samplesBlock, stripTags, type AnnotatedSample, type Fact } from '@eco/shared';
import { createBedrockComposerLlm } from '@eco/shared/src/composer/bedrock-llm';
import { createEcoMigrationClient } from './lib/eco-migration-client.ts';
import { factPackageOf, KIND, loadArchivedSends, prDay, scopeOf, type ArchivedSend } from './lib/int-02-archivo.ts';
import { blindOrder, blocksOf, DEFECT_TYPES, rowRef, selectSample, SHEET_COLUMNS, type KeyEntry, type ReviewBlock } from './lib/int-02-muestra.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string) => process.argv.includes(`--${name}`);
/** Raíz del repositorio: este archivo vive en `scripts/`. */
const REPO = path.resolve(path.dirname(path.resolve(process.argv[1])), '..');

const esc = (s: string) => (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** El texto del motor solo trae negritas y cursivas: lo demás se escapa. */
const inline = (s: string) => esc(s).replace(/&lt;(\/?)(strong|em|b|i)&gt;/g, '<$1$2>');

interface Item { email: number; send: ArchivedSend; kind: string; blocks: ReviewBlock[] }

// ------------------------------------------------------------------ página por correo

const FACT_GROUPS: Array<[string, RegExp]> = [
  ['El día que se resume', /^(day_|prev_day_|peak_)/],
  ['Los 7 días y los 7 previos', /^(week_|prev_week_|comment)/],
  ['Nivel a 14 y 28 días', /^level_/],
  ['Asuntos abiertos', /^issue_/],
  ['Día por día', /^series_/],
  ['Tópicos, fuentes, municipios y emociones', /^(topic_|source_|muni_|emotion_)/],
];

function factsHtml(facts: Record<string, Fact>): string {
  const all = Object.values(facts);
  const used = new Set<string>();
  const parts: string[] = [];
  const table = (title: string, list: Fact[]) => {
    if (!list.length) return;
    parts.push(`<h3>${esc(title)}</h3><table>${list.map((f) => `<tr><td class="v">${esc(f.display)}</td><td>${esc(f.label)}</td></tr>`).join('')}</table>`);
  };
  for (const [title, re] of FACT_GROUPS) {
    const list = all.filter((f) => re.test(f.id) && !used.has(f.id));
    list.forEach((f) => used.add(f.id));
    table(title, list);
  }
  table('Otros', all.filter((f) => !used.has(f.id)));
  return parts.join('\n');
}

function sampleHtml(a: AnnotatedSample): string {
  const meta = [a.kindLabel, a.author ? `autor o página: ${a.author}` : null, `escrito el ${a.dayLabel}`, `sentimiento: ${a.sentiment ?? 'n/d'}`].filter(Boolean).join(' · ');
  let parent = '';
  if (a.isComment) {
    parent = a.parent?.dayLabel
      ? `<div class="parent">Responde a una publicación de ${esc(a.parent.author || 'la agencia')} del ${esc(a.parent.dayLabel)}${a.lateReaction ? ' (reacción tardía)' : ''}: ${esc(a.parent.text ?? '')}</div>`
      : '<div class="parent">Responde a una publicación de fecha desconocida.</div>';
  }
  const more = a.moreInThread ? `<div class="parent">+${a.moreInThread} comentarios más sobre la misma publicación.</div>` : '';
  return `<li><div class="meta">${esc(meta)}</div>${parent}<div>${esc(a.text)}</div>${more}</li>`;
}

function samplesHtml(send: ArchivedSend): string {
  const s = send.samples;
  if (!s) return '<p>Sin menciones archivadas.</p>';
  const groups: Array<[string, AnnotatedSample[]]> = [
    ['Menciones del día que se resume', scopeOf(send) === 'day' ? s.today ?? [] : []],
    ['Negativas de los 7 días (las de más interacción)', s.negative ?? []],
    ['Neutrales de los 7 días', s.neutral ?? []],
    ['Positivas de los 7 días', s.positive ?? []],
  ];
  return groups.filter(([, l]) => l.length).map(([t, l]) => `<h3>${esc(t)} (${l.length})</h3><ul class="samples">${l.map(sampleHtml).join('')}</ul>`).join('\n');
}

function emailHtml(it: Item): string {
  const n = String(it.email).padStart(2, '0');
  const blocks = it.blocks.map((b) => `<div class="block"><div class="tag">${esc(b.label)}</div><div class="${b.where === 'titular' ? 'headline' : 'text'}">${inline(b.html)}</div></div>`).join('\n');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Correo ${n}</title><style>
body{font:15px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1b1b1b;background:#f5f5f3;margin:0;padding:24px 16px}
main{max-width:820px;margin:0 auto}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px;border-top:2px solid #1b1b1b;padding-top:12px}
h3{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#555;margin:20px 0 6px}
.sub{color:#555;margin:0 0 20px}.block{background:#fff;border:1px solid #ddd;border-radius:6px;padding:10px 14px;margin:8px 0}
.tag{font-size:12px;color:#666;text-transform:uppercase;letter-spacing:.04em}.headline{font-size:18px;font-weight:600}
table{border-collapse:collapse;width:100%;background:#fff}td{border:1px solid #e2e2e2;padding:4px 8px;vertical-align:top;font-size:13px}
td.v{white-space:nowrap;font-weight:600;text-align:right;width:1%}
ul.samples{list-style:none;padding:0;margin:0}ul.samples li{background:#fff;border:1px solid #e2e2e2;border-radius:6px;padding:8px 12px;margin:6px 0;font-size:13px}
.meta{color:#666;font-size:12px}.parent{color:#444;font-style:italic;margin:2px 0}
</style></head><body><main>
<h1>Correo ${n} · ${esc(it.kind)}</h1>
<p class="sub">Arriba, el texto tal como se envió. Abajo, lo único que el motor tuvo a la vista para escribirlo.</p>
${blocks}
<h2>Los datos que tuvo el motor</h2>
${factsHtml(it.send.facts)}
<h2>Las menciones que tuvo el motor</h2>
<p class="sub">Son una selección, no todas las menciones del periodo.</p>
${samplesHtml(it.send)}
</main></body></html>`;
}

// ------------------------------------------------------------------ juez automático

const JUDGE_SYSTEM = 'Eres un verificador de hechos independiente y estricto. Juzgas un texto de un correo de monitoreo de medios y redes contra los datos reales que se te dan. No sabes quién lo escribió.';
const JUDGE_TASK = `

TAREA: extrae las afirmaciones atómicas del texto (cada bloque va con su código entre corchetes) y juzga cada una contra los datos y las muestras (con sus fechas y fechas de publicación original):
verdadera | verdadera_pero_enganosa (cierta pero deja una impresión falsa u omite algo clave, p. ej. no dice que la publicación es vieja) | exagerada (cuantificador o intensidad mayor que la evidencia) | falsa | sin_respaldo (no se puede comprobar con los datos) | mal_fechada.
En «section» escribe SOLO el código del bloque de donde sale la afirmación (B1, B2…).
Las cifras del texto se comparan con los datos reales; los números pueden venir de los datos dados. Además: headline_drama_0_5 (0 = literal y sobrio, 5 = tabloide: verbos de fuerza, intención atribuida, figuras); old_post_presented_as_day_news (true si el texto presenta como noticia o actividad del día una publicación o reacción a una publicación de más de 2 días sin decirlo); contradictions_between_blocks.`;

function judgePrompt(it: Item): string {
  const pkg = factPackageOf(it.send);
  const scope = scopeOf(it.send);
  const head = scope === 'day'
    ? `AGENCIA: ${it.send.agencyName}\nPERIODO: ${it.send.window?.startYmd} a ${it.send.window?.endYmd} (días calendario cerrados en Puerto Rico). DÍA QUE SE RESUME: ${pkg.dayLabel}.`
    : `AGENCIA: ${it.send.agencyName}\nPERIODO QUE SE RESUME: del ${pkg.startLabel} al ${pkg.endLabel} (${pkg.windowDays} días calendario cerrados en Puerto Rico).`;
  const samples = it.send.samples ? samplesBlock(it.send.samples, { includeToday: scope === 'day', windowDays: pkg.windowDays }) : '(sin muestras)';
  const text = it.blocks.map((b) => `[${b.code}] ${b.label}: ${b.text}`).join('\n');
  return `${head}\n\nDATOS REALES:\n${factsBlock(it.send.facts, false)}\n\n${samples}\n\nTEXTO A VERIFICAR:\n${text}${JUDGE_TASK}`;
}

async function runJudge(items: Item[], dir: string) {
  mkdirSync(dir, { recursive: true });
  const llm = createBedrockComposerLlm(new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' }));
  for (const it of items) {
    const file = path.join(dir, `correo-${String(it.email).padStart(2, '0')}.json`);
    if (existsSync(file)) { console.error(`juez: correo ${it.email} ya está`); continue; }
    // Un Semanal tiene hasta 20 bloques: si la respuesta se corta, se repite con más espacio.
    let done = false;
    for (const maxTokens of [8000, 16000]) {
      try {
        const verdict = await llm.invokeTool({
          role: 'qa', model: COMPOSER_MODEL_SONNET, system: JUDGE_SYSTEM, user: judgePrompt(it), maxTokens, temperature: 0,
          tool: { name: 'submit', description: 'Entrega el resultado estructurado.', input_schema: JUDGE_SCHEMA },
        });
        writeFileSync(file, JSON.stringify(verdict, null, 2));
        console.error(`juez: correo ${it.email} listo`);
        done = true;
        break;
      } catch (err) {
        const msg = (err as Error).message;
        if (!/max_tokens/.test(msg)) { console.error(`juez: correo ${it.email} falló: ${msg}`); break; }
      }
    }
    if (!done) console.error(`juez: correo ${it.email} SIN veredicto`);
  }
}

// ------------------------------------------------------------------ principal

async function main() {
  const out = arg('out');
  if (!out) throw new Error('Falta --out=<carpeta fuera del repositorio>');
  const outAbs = path.resolve(out);
  if (outAbs === REPO || outAbs.startsWith(`${REPO}${path.sep}`)) throw new Error('--out tiene que estar fuera del repositorio: la muestra trae texto de menciones reales');
  const from = arg('from') ?? '2026-11-24';
  const to = arg('to') ?? '2026-12-02';
  const weeklyDay = arg('semanal') ?? '2026-11-27';
  const lo = from < weeklyDay ? from : weeklyDay;
  const hi = to > weeklyDay ? to : weeklyDay;

  const sends = await loadArchivedSends(() => createEcoMigrationClient(), { from: lo, to: hi, cache: arg('cache'), log: (m) => console.error(m) });
  const usable = sends.filter((s) => s.final && !s.degraded);
  const byId = new Map(usable.map((s) => [s.id, s]));
  const picked = selectSample(usable.map((s) => ({ id: s.id, slug: s.slug, kind: KIND[s.templateKey] ?? s.templateKey, day: prDay(s.sentAt), sentAt: s.sentAt })), { from, to, weeklyDay });
  const items: Item[] = blindOrder(picked).map((p, i) => {
    const send = byId.get(p.id)!;
    return { email: i + 1, send, kind: p.kind, blocks: blocksOf(send.final!) };
  });
  if (!items.length) throw new Error('No hay correos en el rango');

  const review = path.join(outAbs, 'para-revisar');
  const internal = path.join(outAbs, '_interno');
  mkdirSync(path.join(review, 'correos'), { recursive: true });
  mkdirSync(internal, { recursive: true });

  for (const it of items) writeFileSync(path.join(review, 'correos', `correo-${String(it.email).padStart(2, '0')}.html`), emailHtml(it));

  const key: KeyEntry[] = items.map((it) => ({
    email: it.email, id: it.send.id, slug: it.send.slug, kind: it.kind, day: prDay(it.send.sentAt),
    blocks: it.blocks.map((b) => ({ code: b.code, where: b.where, text: b.text })),
  }));
  writeFileSync(path.join(internal, 'clave.json'), JSON.stringify({ from, to, weeklyDay, generatedAt: new Date().toISOString(), key }, null, 2));

  const rows = items.flatMap((it) => it.blocks.map((b) => [`Correo ${String(it.email).padStart(2, '0')} · ${it.kind}`, b.label, b.text, '', '', '', rowRef(it.email, b.code)]));
  const sheetJson = path.join(internal, 'muestra.json');
  writeFileSync(sheetJson, JSON.stringify({ columns: SHEET_COLUMNS, defectTypes: DEFECT_TYPES, rows }, null, 2));
  const xlsx = path.join(review, 'muestra-int-02.xlsx');
  execFileSync('python3', [path.join(REPO, 'scripts', 'int-02-muestra-xlsx.py'), sheetJson, xlsx], { stdio: 'inherit' });

  const count = (k: string) => items.filter((i) => i.kind === k).length;
  console.log(`Muestra: ${items.length} correos (${count('Diario')} Diarios del ${from} al ${to}, ${count('Semanal')} Semanales del ${weeklyDay}) · ${rows.length} bloques`);
  const perAgency: Record<string, number> = {};
  for (const it of items) perAgency[it.send.slug] = (perAgency[it.send.slug] ?? 0) + 1;
  console.log(`Por agencia: ${Object.entries(perAgency).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  console.log(`Para entregar: ${review}`);
  console.log(`Interno (no se entrega): ${internal}`);

  if (flag('juez')) await runJudge(items, path.join(internal, 'juez'));
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(2); });
