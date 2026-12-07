/**
 * Perfiles NO editoriales congelados (dic 2026, «Primera plana»).
 *
 * El motor 2.0.0 añade el modo editorial a los perfiles de correo (`daily` y
 * `weekly`). Los perfiles que usa la web (`overview`, `scorecard`, `light`) no
 * cambian: mismos esquemas, mismos prompts y mismo comportamiento de las redes
 * por código. Esta prueba lo fija con huellas sha256 tomadas del motor 1.4.0
 * (commit f650d59, ANTES del cambio): cada huella cubre todo lo que se le
 * manda al modelo (system, user, esquema de la herramienta, modelo y tope de
 * tokens de cada rol) y todo lo que el código hace con la respuesta (texto
 * final, registro de la red de seguridad, defectos de código y avisos).
 *
 * Si una huella cambia, un perfil de la web cambió: o es un error, o es un
 * cambio a propósito y hay que subir la versión de los prompts y actualizar la
 * huella en el mismo commit.
 *
 * Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/composer/frozen-profiles.test.ts
 * Para ver las huellas actuales (y volcar el detalle a una carpeta):
 *   FROZEN_PRINT=1 FROZEN_DUMP=<carpeta> node_modules/.bin/tsx --test …
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSustainedLevel } from '../narratives/sustained-level';
import type { OpenIssuesResult } from '../narratives/open-issues';
import { compose } from './compose';
import type { ComposerProfileId } from './profiles';
import { fixtureInput } from './test-fixtures';
import type { ComposerInput, ComposerLlm, ComposerLlmRequest } from './types';

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** Un asunto abierto sintético (forma de `buildOpenIssues`). */
const OPEN_ISSUES = {
  agency: { slug: 'ddecpr', name: 'Departamento de Desarrollo Económico y Comercio', short: 'DDEC', article: 'el' },
  asOf: '2026-11-01',
  windows: { week: { from: '2026-10-26', to: '2026-11-01' }, prevWeek: { from: '2026-10-19', to: '2026-10-25' } },
  issues: [{
    id: 'i1', name: 'Reforma de permisos del DDEC', lead: null, narrativeIds: ['n1'],
    week: 22, prevWeek: 9, negWeek: 12, posWeek: 2, negPct: 55,
    openSince: '2026-10-20', firstEverDay: '2026-10-20', daysOpen: 13, reopened: false, lastDay: '2026-11-01',
    stage: 'rising',
    voice: { key: 'radio-isla', label: 'Radio Isla', basis: 'interactions', value: 40, total: 100, sharePct: 40, mentions: 3, media: true },
    voices: 6, score: 34,
  }],
  openCount: 1,
  coverage: { weekTotal: 699, inIssues: 22, pct: 3 },
  thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
} as unknown as OpenIssuesResult;

/** Entrada con nivel sostenido y un asunto abierto: ejercita las reglas de INT-01 e INT-02. */
function frozenInput(): ComposerInput {
  const input = fixtureInput();
  const series = Array.from({ length: 28 }, (_, k) => ({
    date: new Date(Date.parse('2026-11-01T00:00:00Z') - k * 86_400_000).toISOString().slice(0, 10), negative: 13, neutral: 6, positive: 1,
  }));
  return { ...input, sustainedLevel: buildSustainedLevel(series, '2026-11-01'), openIssues: OPEN_ISSUES, extraContext: 'Texto de contexto de prueba.' };
}

const FINDINGS = {
  threads: [{ id: 't1', what: 'Usuarios preguntaron por la panadería', evidence: ['D1'], kind: 'reaccion_tardia_a_publicacion_anterior', origin_day: 'lunes 26 de octubre', who_said: 'usuarios en Facebook' }],
  week: { negative: [{ what: 'Un abogado advirtió lagunas en la reforma de permisos', evidence: ['N1'], who_said: 'Radio Isla', dates: 'miércoles 28 de octubre' }], neutral: [], positive: [] },
  tone_of_day: 'día tranquilo con reacciones tardías',
  cautions: ['No afirmar que no hubo cobertura.'],
};

/** Borrador del redactor: con defectos de todos los tipos que el código ve. */
const WRITER = {
  headline: 'La conversación se calma tras la publicación del lunes 26 y el Senado aprieta',
  paragraph: 'El domingo el volumen bajó a {{day_total}} menciones. Al menos 41 usuarios se quejaron. El Tribunal anuló el contrato; el asunto lleva {{issue_1_days_open}} días abierto. Quedan {{nope}} dudas.',
  highlights: [
    'La reforma concentró la mayor parte de la negatividad de la semana.',
    'Un usuario preguntó la dirección.',
    'Las negativas subieron {{week_neg_delta_abs}} contra la semana previa.',
  ],
  insights: { negative: ['Un abogado advirtió lagunas en la reforma de permisos el miércoles 28.'], neutral: ['La serie del Mes de la Manufactura concentró la semana.'], positive: [] },
  comparison: ['Las menciones pasaron de {{prev_week_total}} a {{week_total}}.'],
  sections: {
    signal: { narrative: 'Domina la manufactura con {{topic_1}} menciones.', points: ['Radio Isla informó sobre la reforma.', 'Una ola que dispara las críticas.'] },
    emerging: { narrative: 'La reforma de permisos lleva {{issue_1_days_open}} días abierta.', points: [] },
    crisis: { narrative: 'Las críticas bajaron y la situación mejora.', points: ['Un abogado advirtió lagunas.'] },
  },
};

/** Borrador del corrector: arregla parte y deja parte, para que actúen las redes. */
const CORRECTED = {
  ...WRITER,
  headline: 'Usuarios preguntaron por la panadería que el DDEC destacó el lunes 26',
  paragraph: 'El domingo el volumen bajó a {{day_total}} menciones. Varios usuarios preguntaron por la panadería. Al menos 41 usuarios se quejaron.',
};

function mockLlm(correctorFixes: boolean) {
  const calls: ComposerLlmRequest[] = [];
  const pick = (req: ComposerLlmRequest, d: typeof WRITER) => {
    const props = (req.tool.input_schema as { properties: Record<string, unknown> }).properties;
    const out: Record<string, unknown> = { headline: d.headline, paragraph: d.paragraph, highlights: d.highlights };
    if (props.insights) out.insights = d.insights;
    if (props.comparison) out.comparison = d.comparison;
    if (props.sections) out.sections = d.sections;
    return out;
  };
  const llm: ComposerLlm = {
    async invokeTool(req) {
      calls.push(req);
      if (req.role === 'analyst') return FINDINGS;
      if (req.role === 'writer') return pick(req, WRITER);
      // Sin arreglo del corrector, todo el trabajo queda para las redes por código.
      if (req.role === 'corrector') return pick(req, correctorFixes ? CORRECTED : WRITER);
      if (req.role === 'qa') return { defects: [{ where: 'párrafo', quote: 'Al menos 41 usuarios', type: 'cuantificador', why: 'no hay 41 muestras', fix: 'quitar' }] };
      return { findings: [] };
    },
  };
  return { llm, calls };
}

async function run(profile: ComposerProfileId, correctorFixes: boolean) {
  const { llm, calls } = mockLlm(correctorFixes);
  const r = await compose(profile, frozenInput(), { llm, dryRun: true, sleep: async () => {}, backoffMs: 0 });
  const prompts = calls.map((c) => ({ role: c.role, model: c.model, system: c.system, user: c.user, tool: c.tool, maxTokens: c.maxTokens, temperature: c.temperature }));
  const c = r.composition;
  const behavior = {
    final: r.final, subject: r.subject, degraded: r.degraded, errors: c.errors,
    findings: c.findings, draft1Raw: c.draft1Raw, draft1: c.draft1, draft2Raw: c.draft2Raw, draft2: c.draft2,
    qaCode: c.qa.code, safetyNetLog: c.safetyNetLog, residual: c.residualCodeProblems, warnings: c.warnings, models: c.models,
  };
  return { prompts, behavior };
}

async function fingerprint(profile: ComposerProfileId): Promise<{ prompts: string; behavior: string; detail: unknown }> {
  const fixed = await run(profile, true);
  const unfixed = await run(profile, false);
  const prompts = [fixed.prompts, unfixed.prompts];
  const behavior = [fixed.behavior, unfixed.behavior];
  return { prompts: sha(prompts), behavior: sha(behavior), detail: { prompts, behavior } };
}

/** Huellas del motor 1.4.0 (antes del modo editorial). */
const FROZEN: Record<'overview' | 'scorecard' | 'light', { prompts: string; behavior: string }> = {
  overview: { prompts: 'df3defe114b776135f5eeac7afd484c682f241be3a16c360816f85c18e4b25bb', behavior: '98cf219cd5b2bf650d0e0d2f071f6adbc68c6e2d5420e659ec012283c1e5a175' },
  scorecard: { prompts: 'eb9a8496a4a1d35fb9c2d4747d3001dfea4dfa7cd0ce828585e7e2cdb8e862a9', behavior: 'c8658467ba132c81ef3729ceda60bee5123096e79d2d9c72f479e8b3020dfd49' },
  light: { prompts: 'fa7a5b2a2e6a5f54f055e2d06dbdf94125a82067178a788cb6049642ea6c7ec7', behavior: 'c8e3a82111501211529e5804991b6ed9a18bdcca3ab7ca4a88d1f5359286499d' },
};

for (const profile of ['overview', 'scorecard', 'light'] as const) {
  test(`perfil ${profile}: prompts, esquemas y comportamiento idénticos al motor 1.4.0`, async () => {
    const fp = await fingerprint(profile);
    if (process.env.FROZEN_DUMP) {
      mkdirSync(process.env.FROZEN_DUMP, { recursive: true });
      writeFileSync(join(process.env.FROZEN_DUMP, `${profile}.json`), JSON.stringify(fp.detail, null, 1));
    }
    if (process.env.FROZEN_PRINT) {
      console.log(`${profile}: { prompts: '${fp.prompts}', behavior: '${fp.behavior}' },`);
      return;
    }
    assert.equal(fp.prompts, FROZEN[profile].prompts, `cambió lo que se le manda al modelo en el perfil ${profile}`);
    assert.equal(fp.behavior, FROZEN[profile].behavior, `cambió lo que el código hace con la respuesta en el perfil ${profile}`);
  });
}
