/**
 * INT-02 (cierre) — prueba retroactiva del chequeo por código del titular.
 * SOLO LECTURA.
 *
 * Lee de `report_send_log` los correos programados ya enviados y aplica
 * `headlineDefects` a los tres titulares de cada uno: el del redactor, el del
 * corrector y el que se envió. Dice además qué habría hecho el motor nuevo con
 * el titular enviado (dejarlo, volver al del redactor o poner el determinista).
 *
 * Cada marca dura sobre un titular ENVIADO se revisa a mano: si la afirmación
 * se sostenía, es un falso positivo y la regla se ajusta antes de desplegar.
 *
 * Uso:
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/int-02-titulares-backtest.ts --from=2026-11-05 --to=2026-11-30
 *   node_modules/.bin/tsx scripts/int-02-titulares-backtest.ts --cache=/ruta/fuera/del/repo.json   # no repite consultas
 *   node_modules/.bin/tsx scripts/int-02-titulares-backtest.ts --json
 */
import { enforceHeadline, hardHeadlineDefects, headlineDefects, type CodeDefect } from '@eco/shared';
import { createEcoMigrationClient } from './lib/eco-migration-client.ts';
import { addDays, factPackageOf, KIND, loadArchivedSends, prDay, scopeOf, todayPr, type ArchivedSend } from './lib/int-02-archivo.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

export interface HeadlineBacktestRow {
  day: string;
  kind: string;
  slug: string;
  writer: string;
  corrector: string | null;
  sent: string;
  writerDefects: CodeDefect[];
  correctorDefects: CodeDefect[];
  sentDefects: CodeDefect[];
  /** Lo que haría el motor nuevo con el titular enviado. */
  action: 'igual' | 'titular_revertido' | 'titular_reemplazado';
  after: string;
  /** El revisor por modelo marcó el titular del redactor. */
  qaFlaggedWriter: boolean;
}

export function backtestOne(s: ArchivedSend): HeadlineBacktestRow | null {
  if (!s.final || !s.draft1) return null;
  const pkg = factPackageOf(s);
  const scope = scopeOf(s);
  const ctx = { pkg, scope, agencyNames: [s.agencyName, s.agencyShortName] };
  const writer = s.draft1.headline ?? '';
  const corrector = s.draft2?.headline ?? null;
  const writerDefects = headlineDefects(writer, ctx);
  const qaFlaggedWriter = s.qaAgent.some((d) => /titular/i.test(d.where ?? ''));
  // Igual que `compose`: el del redactor sirve de reemplazo solo si nadie le marcó nada.
  const writerUsable = !!s.draft2
    && !s.qaCode.some((d) => d.where === 'titular')
    && hardHeadlineDefects(writerDefects).length === 0
    && !qaFlaggedWriter;
  const r = enforceHeadline(s.final, { ...ctx, writerHeadline: writerUsable ? writer : null });
  return {
    day: prDay(s.sentAt), kind: KIND[s.templateKey] ?? s.templateKey, slug: s.slug,
    writer, corrector, sent: s.final.headline,
    writerDefects, correctorDefects: corrector === null ? [] : headlineDefects(corrector, ctx),
    sentDefects: headlineDefects(s.final.headline, { ...ctx, body: s.final }),
    action: (r.log[0]?.action as HeadlineBacktestRow['action']) ?? 'igual', after: r.draft.headline, qaFlaggedWriter,
  };
}

const fmt = (ds: CodeDefect[]) => ds.map((d) => `${d.type.replace(/^titular_/, '')} «${d.quote}»`).join(' · ');

async function main() {
  const to = arg('to') ?? todayPr();
  const from = arg('from') ?? addDays(to, -6);
  const sends = await loadArchivedSends(() => createEcoMigrationClient(), { from, to, cache: arg('cache'), log: (m) => console.error(m) });
  const rows = sends.map(backtestOne).filter((r): r is HeadlineBacktestRow => !!r);
  const hard = (ds: CodeDefect[]) => hardHeadlineDefects(ds);
  const soft = (ds: CodeDefect[]) => ds.filter((d) => d.severity === 'soft');
  const count = (pick: (r: HeadlineBacktestRow) => CodeDefect[]) => rows.filter((r) => pick(r).length).length;
  const totals = {
    correos: rows.length,
    redactorConDuro: count((r) => hard(r.writerDefects)),
    correctorConDuro: count((r) => hard(r.correctorDefects)),
    enviadoConDuro: count((r) => hard(r.sentDefects)),
    enviadoConAvisoDominio: count((r) => r.sentDefects.filter((d) => d.type === 'titular_dominio_sin_respaldo')),
    enviadoConAvisoAncla: count((r) => r.sentDefects.filter((d) => d.type === 'titular_sin_ancla')),
    revertidos: rows.filter((r) => r.action === 'titular_revertido').length,
    reemplazados: rows.filter((r) => r.action === 'titular_reemplazado').length,
    // De los titulares que el revisor por modelo marcó, cuántos marca también el código.
    marcadosPorModelo: rows.filter((r) => r.qaFlaggedWriter).length,
    marcadosPorModeloYCodigo: rows.filter((r) => r.qaFlaggedWriter && hard(r.writerDefects).length).length,
  };
  if (process.argv.includes('--json')) { console.log(JSON.stringify({ from, to, totals, rows }, null, 2)); return; }

  console.log(`INT-02 · prueba retroactiva del titular · correos programados del ${from} al ${to}\n`);
  console.log('TITULARES ENVIADOS con marca dura (revisar a mano cada uno):');
  for (const r of rows.filter((x) => hard(x.sentDefects).length)) {
    console.log(`  ${r.day} ${r.kind.padEnd(7)} ${r.slug.padEnd(12)} «${r.sent}»`);
    console.log(`      marca: ${fmt(hard(r.sentDefects))}`);
    console.log(`      motor nuevo: ${r.action} → «${r.after}»`);
  }
  console.log('\nTITULARES DEL REDACTOR con marca dura (el corrector los habría recibido con su explicación):');
  for (const r of rows.filter((x) => hard(x.writerDefects).length)) {
    console.log(`  ${r.day} ${r.kind.padEnd(7)} ${r.slug.padEnd(12)} «${r.writer}»`);
    console.log(`      marca: ${fmt(hard(r.writerDefects))}${r.qaFlaggedWriter ? '   [también lo marcó el revisor por modelo]' : ''}`);
  }
  console.log('\nTITULARES DEL CORRECTOR con marca dura:');
  for (const r of rows.filter((x) => hard(x.correctorDefects).length)) {
    console.log(`  ${r.day} ${r.kind.padEnd(7)} ${r.slug.padEnd(12)} «${r.corrector}»  ·  ${fmt(hard(r.correctorDefects))}`);
  }
  console.log('\nAVISOS sobre el titular enviado (no cambian nada):');
  for (const r of rows.filter((x) => soft(x.sentDefects).length)) {
    console.log(`  ${r.day} ${r.kind.padEnd(7)} ${r.slug.padEnd(12)} «${r.sent}»  ·  ${fmt(soft(r.sentDefects))}`);
  }
  console.log('\nTotales:');
  for (const [k, v] of Object.entries(totals)) console.log(`  ${k}: ${v}`);
}

if (process.argv[1]?.endsWith('int-02-titulares-backtest.ts')) main().catch((err) => { console.error(err); process.exit(2); });
