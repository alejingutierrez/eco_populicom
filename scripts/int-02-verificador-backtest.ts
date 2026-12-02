/**
 * INT-02 (cierre) — prueba del verificador final contra una muestra ya
 * revisada. SOLO LECTURA sobre producción; una llamada al modelo por correo.
 *
 * Toma los correos de una carpeta `_interno` (la que deja
 * `int-02-muestra-revision.ts`), le pasa a cada uno el verificador con el
 * modelo indicado y guarda sus hallazgos en `_interno/verificador/<modelo>/`.
 * Con `--aplica` guarda además el texto que quedaría tras quitar las oraciones.
 *
 * Uso:
 *   set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
 *   node_modules/.bin/tsx scripts/int-02-verificador-backtest.ts --interno=<carpeta _interno> \
 *     --model=us.anthropic.claude-sonnet-5-5 [--cache=<archivo.json>] [--solo=3,7]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { applyVerifierFindings, normalizeVerifierFindings, verifierBlocks, verifierUser, VERIFIER_SCHEMA, VERIFIER_SYSTEM } from '@eco/shared';
import { createBedrockComposerLlm } from '@eco/shared/src/composer/bedrock-llm';
import { createEcoMigrationClient } from './lib/eco-migration-client.ts';
import { factPackageOf, loadArchivedSends, scopeOf } from './lib/int-02-archivo.ts';
import type { KeyEntry } from './lib/int-02-muestra.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const internal = arg('interno');
  const model = arg('model');
  if (!internal || !model) throw new Error('Faltan --interno=<carpeta _interno> y --model=<id de Bedrock>');
  const meta = JSON.parse(readFileSync(path.join(internal, 'clave.json'), 'utf8')) as { from: string; to: string; weeklyDay: string; key: KeyEntry[] };
  const only = arg('solo')?.split(',').map(Number);
  const to = meta.weeklyDay > meta.to ? meta.weeklyDay : meta.to;
  const sends = await loadArchivedSends(() => createEcoMigrationClient(), { from: meta.from, to, cache: arg('cache'), log: (m) => console.error(m) });
  const byId = new Map(sends.map((s) => [s.id, s]));
  const out = path.join(internal, 'verificador', model.replace(/[^a-zA-Z0-9.-]+/g, '_'));
  mkdirSync(out, { recursive: true });
  const llm = createBedrockComposerLlm(new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' }));
  const todo = meta.key.filter((k) => !only || only.includes(k.email));
  const one = async (k: KeyEntry) => {
    const file = path.join(out, `correo-${String(k.email).padStart(2, '0')}.json`);
    if (existsSync(file)) return;
    const s = byId.get(k.id);
    if (!s?.final) { console.error(`correo ${k.email}: no está en el archivo`); return; }
    const pkg = factPackageOf(s);
    const user = verifierUser({ agencyName: s.agencyName, scope: scopeOf(s), pkg, facts: s.facts, samples: s.samples, final: s.final });
    const t0 = Date.now();
    let maxTokens = 4000;
    for (let a = 1; a <= 3; a++) {
      try {
        const raw = await llm.invokeTool({ role: 'qa', model, system: VERIFIER_SYSTEM, user, maxTokens, temperature: 0, tool: { name: 'submit_findings', description: 'Entrega las oraciones que la evidencia contradice.', input_schema: VERIFIER_SCHEMA } });
        const findings = normalizeVerifierFindings(raw);
        const applied = applyVerifierFindings(s.final, findings);
        writeFileSync(file, JSON.stringify({
          email: k.email, id: k.id, model, seconds: (Date.now() - t0) / 1000, promptChars: user.length,
          blocks: verifierBlocks(s.final).length, findings,
          removed: applied.log.map((e) => ({ where: e.where, text: e.text })), unapplied: applied.unapplied, after: applied.draft,
        }, null, 2));
        console.error(`correo ${k.email}: ${findings.length} hallazgos, ${applied.log.length} oraciones quitadas, ${applied.unapplied.length} sin aplicar (${Math.round((Date.now() - t0) / 1000)} s)`);
        return;
      } catch (err) {
        const msg = (err as Error)?.message ?? String(err);
        console.error(`correo ${k.email} intento ${a}: ${msg.slice(0, 200)}`);
        if (/max_tokens|truncat/i.test(msg)) maxTokens *= 2;
      }
    }
  };
  // De a tres: una llamada por correo y sin prisa.
  for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(one));
}

if (process.argv[1]?.endsWith('int-02-verificador-backtest.ts')) main().catch((err) => { console.error(err); process.exit(2); });
