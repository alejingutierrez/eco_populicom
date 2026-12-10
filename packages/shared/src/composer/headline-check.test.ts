/**
 * Chequeo por código del titular (INT-02, cierre). Los textos son titulares
 * reales de noviembre de 2026 (los que el revisor por modelo marcó y los que
 * no debía marcar). Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/composer/headline-check.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose } from './compose';
import { buildFactPackage } from './facts';
import { enforceHeadline, hardHeadlineDefects, headlineDefects, headlineProperNames, type HeadlineCheckContext } from './headline-check';
import { FIXTURE_SERIES, fixtureInput } from './test-fixtures';
import type { ComposerInput, ComposerLlm, ComposerLlmRequest, Draft } from './types';

// Fixture: domingo 1-nov con 64 menciones (4 negativas); el sábado hubo 28 (4 negativas).
// La semana: 699 menciones contra 168 de la previa; 58 negativas contra 14.
const ctxOf = (input: ComposerInput = fixtureInput(), scope: 'day' | 'period' = 'day'): HeadlineCheckContext => ({
  pkg: buildFactPackage(input), scope, agencyNames: [input.agency.name, input.agency.shortName],
});
const types = (h: string, ctx = ctxOf()) => headlineDefects(h, ctx).map((d) => d.type);
const hard = (h: string, ctx = ctxOf()) => hardHeadlineDefects(headlineDefects(h, ctx)).map((d) => d.type);

/** Mismo fixture con otro último día. */
function withLastDay(day: { negative: number; neutral: number; positive: number }): ComposerInput {
  const input = fixtureInput();
  input.dailySeries = [...FIXTURE_SERIES.slice(0, -1), { date: '2026-11-01', ...day }];
  return input;
}

// ------------------------------------------------------------------ R1 ausencia

test('R1: ausencia sin respaldo en titulares reales', () => {
  for (const h of [
    'El DDEC publicó contenido de Black Friday y PyMEs sin generar reacciones visibles el viernes',
    'El domingo del DDEC fue de reacciones tardías a publicaciones anteriores, no de noticias nuevas',
    'El domingo circularon ecos de la pugna González–Rivera Schatz sin noticias nuevas',
    'El domingo circularon ecos de la denuncia por ATH Móvil y el PAN, sin nuevos desarrollos',
    'Domingo cerró con resúmenes institucionales y dos críticas puntuales sin eco',
    'El anuncio no generó críticas el domingo',
    'Ningún medio cubrió la conferencia del secretario',
    'El secretario presentó el plan y nadie respondió',
  ]) assert.deepEqual(hard(h), ['titular_ausencia_sin_respaldo'], h);
});

test('R1: pasa con el hecho en cero', () => {
  const empty = ctxOf(withLastDay({ negative: 0, neutral: 0, positive: 0 }));
  assert.deepEqual(hard('El domingo 1 de noviembre cerró sin menciones sobre el DDEC', empty), []);
  assert.deepEqual(hard('El domingo cerró sin noticias nuevas', empty), []);
  const noNeg = ctxOf(withLastDay({ negative: 0, neutral: 20, positive: 3 }));
  assert.deepEqual(hard('El DDEC anunció la feria y el domingo cerró sin críticas', noNeg), []);
  // Sin negativas no prueba que no hubo reacciones.
  assert.deepEqual(hard('El DDEC anunció la feria sin generar reacciones', noNeg), ['titular_ausencia_sin_respaldo']);
});

test('R1: no confunde la ausencia de un hecho de la noticia con la de la conversación', () => {
  for (const h of [
    'Gobernadora anuncia expansión de PacTech en Las Piedras; reforma de permisos queda sin acuerdo',
    'Senador afirmó que Suzanne Roig se fue de vacaciones y La Fortaleza no lo confirmó ni negó',
    'PFEI archivó querella de Domenech contra el exsecretario Negrón Reichard por falta de pruebas',
    'Suzanne Roig anunció su renuncia al Departamento de la Familia y la crítica no cesó',
    'Administradora de ASUME no descartó su disponibilidad para dirigir el DF',
    'Ríos Pierluisi confirmó que IHOP tampoco notificó al DDEC sobre su cierre',
    'Rivera Schatz dijo que la gobernadora no tiene viabilidad; ella lo retó a una primaria',
  ]) assert.deepEqual(hard(h), [], h);
});

test('R1: lo citado entre comillas no es prosa del redactor', () => {
  assert.deepEqual(hard('El secretario dijo que el anuncio pasó "sin críticas" en la Cámara'), []);
  assert.deepEqual(hard('Sigue abierto el asunto «Feria sin reacciones» en el DDEC'), []);
});

// ------------------------------------------------------------------ R2 superlativo y exclusividad

test('R2: superlativo de un periodo que el paquete no cubre', () => {
  for (const h of [
    'El DDEC publicó su saludo de Acción de Gracias y cerró la semana más tranquila del mes',
    'El jueves fue el día con más críticas del año para el DDEC',
    'El Departamento cerró su peor semana en lo que va del cuatrienio',
    'Las menciones del DDEC marcan un récord tras el anuncio',
    'El domingo solo se habló de la renuncia de Roig',
    'La renuncia de Roig fue el único tema del domingo',
  ]) assert.deepEqual(hard(h), ['titular_superlativo_sin_respaldo'], h);
});

test('R2: «récord» de la fuente no es de la conversación', () => {
  assert.deepEqual(hard('El DDEC anunció un récord de exportaciones en octubre'), []);
});

test('R2: la posición del día se comprueba contra la serie', () => {
  // El domingo (64) no es ni el día más alto (167) ni el más bajo (28) de la semana.
  assert.deepEqual(hard('Jay Fonseca publicó una encuesta; el domingo fue el día de menos menciones'), ['titular_superlativo_sin_respaldo']);
  assert.deepEqual(hard('El domingo fue el día con más menciones de la semana'), ['titular_superlativo_sin_respaldo']);
  const low = ctxOf(withLastDay({ negative: 1, neutral: 3, positive: 0 }));
  assert.deepEqual(hard('Jay Fonseca publicó una encuesta; el domingo fue el día de menos menciones', low), []);
  assert.deepEqual(hard('El domingo fue el menos activo de la semana', low), []);
  const high = ctxOf(withLastDay({ negative: 40, neutral: 200, positive: 10 }));
  assert.deepEqual(hard('La renuncia hizo del domingo el día con más menciones', high), []);
  // El Semanal no resume un día: no se le pide.
  assert.deepEqual(hard('El jueves fue el día con más menciones', ctxOf(fixtureInput(), 'period')), []);
});

test('R2: «una sola mención» y «la única mención» con una mención', () => {
  const one = ctxOf(withLastDay({ negative: 0, neutral: 1, positive: 0 }));
  assert.deepEqual(hard('El sábado 28 de noviembre registró una sola mención, sobre un proyecto científico vinculado al DDEC', one), []);
  assert.deepEqual(hard('La única mención del domingo fue sobre un proyecto científico', one), []);
  assert.deepEqual(hard('La única mención del domingo fue sobre un proyecto científico'), ['titular_superlativo_sin_respaldo']);
});

// ------------------------------------------------------------------ R3 dirección

test('R3: dirección contra la variación del periodo', () => {
  // Domingo 64 contra 28 del sábado: subió.
  assert.deepEqual(hard('Las menciones bajaron el domingo tras el anuncio'), ['titular_direccion_contra_cifra']);
  assert.deepEqual(hard('El feriado reduce el volumen del domingo'), ['titular_direccion_contra_cifra']);
  assert.deepEqual(hard('Suben las menciones del DDEC tras el anuncio de la feria'), []);
  // Negativas: 4 el sábado y 4 el domingo, no subieron.
  assert.deepEqual(hard('Aumentan las críticas al DDEC por la feria de empleo'), ['titular_direccion_contra_cifra']);
  // La semana: 699 contra 168.
  assert.deepEqual(hard('El volumen de la semana cayó tras el cierre de la feria'), ['titular_direccion_contra_cifra']);
  assert.deepEqual(hard('Crecieron las menciones del DDEC en la semana', ctxOf(fixtureInput(), 'period')), []);
});

test('R3: sin periodo previo no hay base para decir que sube o baja', () => {
  const input = fixtureInput();
  input.prevTotals = null;
  assert.deepEqual(hard('Crecieron las menciones del DDEC', ctxOf(input, 'period')), ['titular_direccion_contra_cifra']);
});

test('R3: falsos positivos conocidos', () => {
  for (const h of [
    'La OATRH informó que no procede aumento salarial para Suzanne Roig si regresa a Assmca',
    'Encendido navideño y acciones ejecutivas llenan un sábado de bajo volumen',
    'ODSEC y el DF lanzan campaña navideña para adultos mayores en un jueves de bajo volumen',
    'El sábado del DDEC se redujo a comentarios tardíos y un resumen semanal propio',
    'Alcalde pide una mejora salarial y el municipio cede terrenos al DDEC',
    'El secretario bajó el arancel y las menciones lo recogieron sin sobresaltos en el tono',
    'El domingo fue un día de baja actividad para el DDEC',
    'Sigue abierto el asunto «Bajan las menciones del DDEC»',
    'Gobernadora sube el salario mínimo; el Senado pide más menciones del tema en la sesión',
  ]) assert.deepEqual(hard(h).filter((t) => t === 'titular_direccion_contra_cifra'), [], h);
});

// ------------------------------------------------------------------ avisos

test('R4: «concentra» y «domina» son aviso, no defecto duro', () => {
  for (const h of [
    'Marcha de la Indignación Nacional en San Juan concentra las críticas del viernes',
    'Análisis y recuentos sobre la renuncia de Roig dominan un viernes de bajo volumen',
    'El domingo del DDEC estuvo dominado por reacciones tardías a publicaciones anteriores',
  ]) {
    assert.deepEqual(hard(h), [], h);
    assert.ok(types(h).includes('titular_dominio_sin_respaldo'), h);
  }
});

test('R5: nombres propios del titular y ancla en el cuerpo', () => {
  assert.deepEqual(headlineProperNames('González confirma licitación tras fallo contra LUMA; el feriado reduce el volumen'), ['LUMA']);
  assert.deepEqual(headlineProperNames('Jay Fonseca visitó el local cerrado que Familia alquila en Bayamón'), ['Jay', 'Fonseca', 'Familia', 'Bayamón']);
  assert.deepEqual(headlineProperNames('DDEC activó feria en Mayagüez para cesanteados'), ['DDEC', 'Mayagüez']);

  const body: Draft = {
    headline: '', paragraph: 'Jay Fonseca visitó el local que el Departamento alquila en Bayamon.', highlights: ['NotiCel publicó el contrato.'],
  };
  const ctx = { ...ctxOf(), body };
  const d = headlineDefects('Jay Fonseca y Telemundo visitaron el local del DDEC en Bayamón', ctx);
  assert.deepEqual(d.map((x) => [x.type, x.quote, x.severity]), [['titular_sin_ancla', 'Telemundo', 'soft']]);
  // Sin cuerpo no se revisa el ancla.
  assert.deepEqual(types('Jay Fonseca y Telemundo visitaron el local del DDEC en Bayamón'), []);
});

// ------------------------------------------------------------------ enforceHeadline

test('enforceHeadline: vuelve al titular del redactor si pasa; si no, al determinista', () => {
  const ctx = ctxOf();
  const draft: Draft = { headline: 'El DDEC publicó la feria sin generar reacciones', paragraph: 'El DDEC publicó la feria.', highlights: [] };

  const same = enforceHeadline({ ...draft, headline: 'El DDEC publicó la feria de empleo en Mayagüez' }, { ...ctx, writerHeadline: 'otro' });
  assert.equal(same.log.length, 0);
  assert.equal(same.draft.headline, 'El DDEC publicó la feria de empleo en Mayagüez');

  const back = enforceHeadline(draft, { ...ctx, writerHeadline: 'El DDEC publicó la convocatoria de la feria' });
  assert.equal(back.draft.headline, 'El DDEC publicó la convocatoria de la feria');
  assert.deepEqual(back.log.map((l) => [l.action, l.text, l.after]), [['titular_revertido', draft.headline, 'El DDEC publicó la convocatoria de la feria']]);
  assert.equal(back.log[0].reasons[0].type, 'titular_ausencia_sin_respaldo');

  // El del redactor tiene el mismo defecto: determinista.
  const det = enforceHeadline(draft, { ...ctx, writerHeadline: 'El domingo cerró sin críticas' });
  assert.equal(det.draft.headline, 'Domingo 1 de noviembre: 64 menciones, 4 negativas y 6 positivas');
  assert.equal(det.log[0].action, 'titular_reemplazado');
  assert.equal(det.log[0].after, det.draft.headline);
  // Sin candidato: determinista.
  assert.equal(enforceHeadline(draft, ctx).log[0].action, 'titular_reemplazado');
  // El determinista pasa sus propias reglas.
  assert.deepEqual(hardHeadlineDefects(headlineDefects(det.draft.headline, ctx)), []);
});

// ------------------------------------------------------------------ dentro de compose

const FINDINGS = { threads: [], week: { negative: [], neutral: [], positive: [] } };
// Cuerpo limpio de un correo «Primera plana» (sin cifras; la viñeta abre con su titular).
const BODY = {
  paragraph: 'Varios usuarios preguntaron el domingo por la panadería que el DDEC destacó el lunes 26.',
  highlights: ['<strong>Un usuario preguntó la dirección</strong> El comentario llegó el domingo a la publicación del lunes 26.'],
  insights: { negative: [], neutral: [], positive: [] },
};
type Handler = (req: ComposerLlmRequest) => unknown;
function mockLlm(handlers: Partial<Record<ComposerLlmRequest['role'], Handler>>) {
  const calls: ComposerLlmRequest[] = [];
  const llm: ComposerLlm = {
    async invokeTool(req) {
      calls.push(req);
      const h = handlers[req.role] ?? (req.role === 'verifier' ? () => ({ findings: [] }) : undefined);
      if (!h) throw new Error(`sin handler para ${req.role}`);
      return h(req);
    },
  };
  return { llm, calls };
}
const fast = { sleep: async () => {}, backoffMs: 0 };

test('compose: el titular con ausencia del redactor va al corrector con su explicación', async () => {
  const { llm, calls } = mockLlm({
    analyst: () => FINDINGS,
    writer: () => ({ ...BODY, headline: 'Usuarios preguntaron por la panadería y el domingo cerró sin críticas' }),
    qa: () => ({ defects: [] }),
    corrector: () => ({ ...BODY, headline: 'Usuarios preguntaron por la panadería del Mes de la Manufactura' }),
  });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  assert.deepEqual(calls.map((c) => c.role), ['analyst', 'writer', 'qa', 'corrector', 'verifier']);
  assert.match(calls[3].user, /titular_ausencia_sin_respaldo/);
  assert.match(calls[3].system + calls[3].user, /afirma que algo NO pasó/);
  assert.equal(r.final.headline, 'Usuarios preguntaron por la panadería del Mes de la Manufactura');
  assert.deepEqual(r.composition.residualCodeProblems, []);
  assert.ok(r.composition.qa.code.some((d) => d.type === 'titular_ausencia_sin_respaldo'));
});

test('compose: si el corrector introduce la ausencia, se vuelve al titular limpio del redactor', async () => {
  const writerHeadline = 'Usuarios preguntaron por la panadería del Mes de la Manufactura';
  const bad = 'Usuarios preguntaron por la panadería sin generar reacciones de la agencia';
  const { llm } = mockLlm({
    analyst: () => FINDINGS,
    writer: () => ({ ...BODY, headline: writerHeadline }),
    qa: () => ({ defects: [{ where: 'viñeta 1', quote: 'Un usuario', type: 'otro', why: 'y', fix: 'z' }] }),
    corrector: () => ({ ...BODY, headline: bad }),
  });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  assert.equal(r.final.headline, writerHeadline);
  const e = r.composition.safetyNetLog.find((l) => l.action === 'titular_revertido');
  assert.ok(e);
  assert.equal(e.text, bad);
  assert.equal(e.after, writerHeadline);
  assert.equal(e.reasons[0].type, 'titular_ausencia_sin_respaldo');
  assert.deepEqual(r.composition.residualCodeProblems, []);
});

test('compose: redactor y corrector con defecto en el titular → determinista, con antes y después', async () => {
  const bad2 = 'El DDEC cerró la semana más tranquila del mes';
  const { llm } = mockLlm({
    analyst: () => FINDINGS,
    writer: () => ({ ...BODY, headline: 'El domingo cerró sin críticas al DDEC' }),
    qa: () => ({ defects: [] }),
    corrector: () => ({ ...BODY, headline: bad2 }),
  });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  // Correo editorial: el titular determinista no lleva conteos.
  assert.equal(r.final.headline, 'Resumen del domingo 1 de noviembre');
  const e = r.composition.safetyNetLog.find((l) => l.action === 'titular_reemplazado');
  assert.ok(e);
  assert.equal(e.text, bad2);
  assert.equal(e.after, r.final.headline);
  assert.equal(e.reasons[0].type, 'titular_superlativo_sin_respaldo');
  assert.equal(r.subject, '[Diario] DDEC · Resumen del domingo 1 de noviembre');
  assert.deepEqual(r.composition.residualCodeProblems, []);
});

test('compose (web): el titular determinista de un perfil no editorial conserva sus cifras', async () => {
  const { llm } = mockLlm({
    analyst: () => FINDINGS,
    writer: () => ({ ...BODY, headline: 'El DDEC cerró la semana más tranquila del mes' }),
    qa: () => ({ defects: [] }),
    corrector: () => ({ ...BODY, headline: 'El DDEC cerró la semana más tranquila del mes' }),
  });
  const r = await compose('overview', fixtureInput(), { llm, ...fast });
  assert.equal(r.final.headline, 'Del lunes 26 de octubre al domingo 1 de noviembre: 699 menciones, 58 negativas y 139 positivas');
});

test('compose: un titular limpio no cambia y no hace correr al corrector', async () => {
  const { llm, calls } = mockLlm({
    analyst: () => FINDINGS,
    writer: () => ({ ...BODY, headline: 'Usuarios preguntaron por la dirección de la panadería' }),
    qa: () => ({ defects: [] }),
  });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  assert.deepEqual(calls.map((c) => c.role), ['analyst', 'writer', 'qa', 'verifier']);
  assert.deepEqual(r.composition.safetyNetLog, []);
  assert.equal(r.composition.composerVersion, 'composer-2.1.0');
});
