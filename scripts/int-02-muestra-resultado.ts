/**
 * INT-02 (cierre) — lee la hoja de la muestra ya revisada y escribe el informe:
 * tasa de defectos por bloque (el criterio 2 de INT-02: menos de 10 %),
 * correos con al menos un defecto, defectos por tipo, agencia y bloque, y la
 * comparación del juez automático contra la persona (PRD-02). No toca la red.
 *
 * Uso:
 *   node_modules/.bin/tsx scripts/int-02-muestra-resultado.ts \
 *     --hoja=<muestra-int-02.xlsx llena> --interno=<carpeta _interno> [--hoja2=<segunda persona>] [--out=<informe.md>]
 *
 * Sale con código 1 si la tasa es de 10 % o más, o si no se revisó nada.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readXlsxRows } from '@eco/shared/src/xlsx-lite';
import { compareReviewers, compareWithJudge, parseFilledRows, summarize, type JudgeVerdict, type KeyEntry } from './lib/int-02-muestra.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const THRESHOLD_PCT = 10;
const pct = (a: number, b: number) => (b > 0 ? `${(Math.round((1000 * a) / b) / 10).toString().replace('.', ',')} %` : 'n/d');
const fmt = (n: number | null) => (n === null ? 'n/d' : `${String(n).replace('.', ',')} %`);

function main() {
  const sheet = arg('hoja');
  const internal = arg('interno');
  if (!sheet || !internal) throw new Error('Faltan --hoja=<xlsx> e --interno=<carpeta _interno>');
  const meta = JSON.parse(readFileSync(path.join(internal, 'clave.json'), 'utf8')) as { from: string; to: string; weeklyDay: string; key: KeyEntry[] };
  const rows = parseFilledRows(readXlsxRows(readFileSync(sheet)));
  const s = summarize(rows, meta.key);

  const L: string[] = [];
  L.push('# INT-02 · resultado de la muestra revisada', '');
  L.push(`Muestra: ${s.emails} correos (Diarios del ${meta.from} al ${meta.to} y Semanales del ${meta.weeklyDay}), ${s.blocks} bloques de texto.`, '');
  L.push(`- Bloques revisados: ${s.reviewed} de ${s.blocks}`);
  L.push(`- Bloques con defecto: ${s.defects}`);
  L.push(`- **Tasa de defectos: ${fmt(s.ratePct)}** (criterio: menos de ${THRESHOLD_PCT} %)`);
  L.push(`- Correos con al menos un defecto: ${s.emailsWithDefect} de ${s.emailsReviewed} revisados (${pct(s.emailsWithDefect, s.emailsReviewed)})`, '');
  const table = (title: string, first: string, o: Record<string, { reviewed: number; defects: number }>) => {
    L.push(`## ${title}`, '', `| ${first} | Revisados | Con defecto | Tasa |`, '|---|---|---|---|');
    for (const [k, v] of Object.entries(o).sort((a, b) => b[1].defects - a[1].defects)) L.push(`| ${k} | ${v.reviewed} | ${v.defects} | ${pct(v.defects, v.reviewed)} |`);
    L.push('');
  };
  L.push('## Defectos por tipo', '', '| Tipo | Bloques |', '|---|---|');
  for (const [k, v] of Object.entries(s.byType).sort((a, b) => b[1] - a[1])) L.push(`| ${k} | ${v} |`);
  if (!Object.keys(s.byType).length) L.push('| (ninguno) | 0 |');
  L.push('');
  table('Por agencia', 'Agencia', s.byAgency);
  table('Por tipo de correo', 'Correo', s.byKind);
  table('Por bloque', 'Bloque', s.byBlock);

  const defects = rows.filter((r) => r.defect);
  if (defects.length) {
    L.push('## Los bloques marcados', '');
    const byEmail = new Map(meta.key.map((k) => [k.email, k]));
    for (const r of defects) {
      const k = byEmail.get(r.email);
      const b = k?.blocks.find((x) => x.code === r.code);
      L.push(`- Correo ${String(r.email).padStart(2, '0')} (${k?.slug}, ${k?.kind}, ${k?.day}) · ${b?.where ?? r.code} · ${r.type ?? 'sin tipo'}${r.comment ? ` · «${r.comment}»` : ''}`, `  - «${b?.text ?? ''}»`);
    }
    L.push('');
  }

  const second = arg('hoja2');
  if (second) {
    const c = compareReviewers(rows, parseFilledRows(readXlsxRows(readFileSync(second))));
    L.push('## Acuerdo entre las dos personas', '', `Bloques que revisaron las dos: ${c.compared}. Coinciden en ${c.agree} (${fmt(c.agreementPct)}). Las dos marcan defecto en ${c.bothDefect}; solo la primera en ${c.onlyA}; solo la segunda en ${c.onlyB}.`, '');
  }

  const judgeDir = path.join(internal, 'juez');
  if (existsSync(judgeDir)) {
    const judge = new Map<number, JudgeVerdict>();
    for (const f of readdirSync(judgeDir)) {
      const n = f.match(/^correo-(\d+)\.json$/)?.[1];
      if (n) judge.set(Number(n), JSON.parse(readFileSync(path.join(judgeDir, f), 'utf8')));
    }
    const a = compareWithJudge(rows, meta.key, judge);
    L.push('## Juez automático contra la persona (PRD-02)', '');
    L.push(`Bloques comparados: ${a.compared} (${judge.size} correos con veredicto del juez).`, '');
    L.push('| | La persona marca defecto | La persona no marca |', '|---|---|---|');
    L.push(`| El juez marca | ${a.both} | ${a.onlyJudge} |`, `| El juez no marca | ${a.onlyHuman} | ${a.neither} |`, '');
    L.push(`- De los defectos que vio la persona, el juez vio ${fmt(a.recallPct)}.`);
    L.push(`- De lo que marcó el juez, la persona también lo marcó en ${fmt(a.precisionPct)}.`);
    L.push(`- Coinciden en ${fmt(a.agreementPct)} de los bloques.`);
    if (a.judgeUnmapped) L.push(`- ${a.judgeUnmapped} afirmaciones del juez no se pudieron asignar a un bloque.`);
    L.push('');
  }

  const report = L.join('\n');
  const out = arg('out');
  if (out) writeFileSync(out, report);
  console.log(report);
  process.exit(s.reviewed === 0 || (s.ratePct ?? 100) >= THRESHOLD_PCT ? 1 : 0);
}

try { main(); } catch (err) { console.error(err instanceof Error ? err.message : err); process.exit(2); }
