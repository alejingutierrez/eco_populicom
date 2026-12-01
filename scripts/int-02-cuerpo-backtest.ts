/**
 * INT-02 (cierre) — prueba retroactiva de los chequeos por código del cuerpo
 * (`bodyClaimDefects`: asunto sin nombrar, dominio sin respaldo, conteo usado
 * como monto). SOLO LECTURA.
 *
 * Aplica las reglas al borrador con marcadores que se envió (el del corrector
 * o, si no corrió, el del redactor) y lista cada oración que el motor nuevo
 * habría quitado. Cada una se revisa a mano: si la afirmación se sostenía, es
 * un falso positivo y la regla se ajusta antes de desplegar.
 *
 * Uso:
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/int-02-cuerpo-backtest.ts --from=2026-11-05 --to=2026-11-30 [--cache=<fuera del repo>.json]
 */
import { bodyClaimDefects, enforceBodyClaims, fillDraft, stripTags } from '@eco/shared';
import { createEcoMigrationClient } from './lib/eco-migration-client.ts';
import { addDays, factPackageOf, KIND, loadArchivedSends, prDay, scopeOf, todayPr } from './lib/int-02-archivo.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const to = arg('to') ?? todayPr();
  const from = arg('from') ?? addDays(to, -6);
  const sends = await loadArchivedSends(() => createEcoMigrationClient(), { from, to, cache: arg('cache'), log: (m) => console.error(m) });
  const byType: Record<string, number> = {};
  let emails = 0;
  let touched = 0;
  let sentences = 0;
  for (const s of sends) {
    const raw = s.draft2Raw ?? s.draft1Raw;
    if (!raw) continue;
    emails += 1;
    const pkg = factPackageOf(s);
    const ctx = { facts: pkg.facts, scope: scopeOf(s) };
    const defects = bodyClaimDefects(raw, ctx);
    if (!defects.length) continue;
    touched += 1;
    for (const d of defects) byType[d.type] = (byType[d.type] ?? 0) + 1;
    console.log(`\n${prDay(s.sentAt)} ${(KIND[s.templateKey] ?? s.templateKey).padEnd(7)} ${s.slug}`);
    for (const e of enforceBodyClaims(raw, ctx).log) {
      sentences += 1;
      const text = stripTags(fillDraft({ headline: '', paragraph: e.text, highlights: [] }, pkg.facts, { keepInvalid: true }).filled.paragraph);
      console.log(`  [${e.where}] ${e.reasons.map((r) => `${r.type} ${r.quote}`).join(' · ')}\n      «${text}»`);
    }
  }
  console.log(`\nCorreos: ${emails} · con alguna marca: ${touched} · oraciones que se quitarían: ${sentences}`);
  for (const [k, v] of Object.entries(byType)) console.log(`  ${k}: ${v}`);
}

if (process.argv[1]?.endsWith('int-02-cuerpo-backtest.ts')) main().catch((err) => { console.error(err); process.exit(2); });
