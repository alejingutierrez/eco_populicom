/**
 * Verificador final (INT-02, cierre). Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/composer/verifier.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose } from './compose';
import { fixtureInput } from './test-fixtures';
import type { ComposerLlm, ComposerLlmRequest, Draft } from './types';
import { dependsOnPreviousSentence } from './safety-net';
import { applyVerifierFindings, normalizeVerifierFindings, sentenceMatchesQuote, usableHeadlineFix, verifierBlocks, verifierUser, type VerifierFinding } from './verifier';

const DRAFT: Draft = {
  headline: 'Johnson & Johnson anuncia expansión en tres municipios',
  paragraph: 'La gobernadora anunció el martes una inversión de <strong>Johnson & Johnson</strong>. Residente aseguró en entrevista con El Nuevo Día que le denegaron créditos contributivos. A 14 días el 27 % de las menciones es negativo y a 28 días el 28 %.',
  highlights: ['Varios usuarios cuestionaron el anuncio: uno dijo que estos proyectos no se gestan en dos años y otro lo calificó de «logros falsos».', 'Primera Hora tituló la reacción como «un jonrón con las bases llenas».'],
  insights: { negative: [], neutral: ['Artesanos celebraron el balance del programa.'], positive: [] },
};
const f = (block: string, quote: string, type: VerifierFinding['type'] = 'atribucion'): VerifierFinding => ({ block, quote, type, why: 'no lo dice la mención', evidence: '…' });

test('bloques: los mismos códigos que ve quien revisa, sin HTML y sin vacíos', () => {
  assert.deepEqual(verifierBlocks(DRAFT).map((b) => `${b.code}:${b.where}`), ['B1:titular', 'B2:párrafo', 'B3:viñeta 1', 'B4:viñeta 2', 'B5:insight neutral 1']);
  assert.doesNotMatch(verifierBlocks(DRAFT)[1].text, /<strong>/);
});

test('aplica: quita la oración citada y deja el resto del bloque', () => {
  const r = applyVerifierFindings(DRAFT, [f('B2', 'Residente aseguró en entrevista con El Nuevo Día que le denegaron créditos contributivos.')]);
  assert.equal(r.draft.paragraph, 'La gobernadora anunció el martes una inversión de <strong>Johnson & Johnson</strong>. A 14 días el 27 % de las menciones es negativo y a 28 días el 28 %.');
  assert.equal(r.log.length, 1);
  assert.equal(r.log[0].action, 'frase_removida');
  assert.equal(r.log[0].reasons[0].type, 'verificador');
  assert.deepEqual(r.unapplied, []);
});

test('aplica: un ítem que queda vacío se retira; los demás no se mueven', () => {
  const r = applyVerifierFindings(DRAFT, [f('B4', 'Primera Hora tituló la reacción como «un jonrón con las bases llenas».')]);
  assert.equal(r.draft.highlights.length, 1);
  assert.match(r.draft.highlights[0], /logros falsos/);
  assert.equal(r.draft.insights?.neutral.length, 1);
});

test('aplica: la cita recortada o con otras comillas también se encuentra', () => {
  assert.equal(sentenceMatchesQuote(DRAFT.highlights[0], 'Varios usuarios cuestionaron el anuncio: uno dijo que estos proyectos no se gestan en dos años y otro lo calificó de "logros falsos"'), true);
  assert.equal(sentenceMatchesQuote(DRAFT.highlights[0], 'Primera Hora tituló la reacción'), false);
});

test('aplica: el titular no se toca, la oración de nivel tampoco, y la cita que no aparece queda sin aplicar', () => {
  const r = applyVerifierFindings(DRAFT, [
    f('B1', 'Johnson & Johnson anuncia expansión en tres municipios'),
    f('B2', 'A 14 días el 27 % de las menciones es negativo y a 28 días el 28 %.', 'cifra_de_otro_sujeto'),
    f('B3', 'Esta oración no está en el bloque y no debe quitar nada del texto.'),
    f('B9', 'Bloque que no existe.'),
  ]);
  assert.deepEqual(r.draft, DRAFT);
  assert.deepEqual(r.log, []);
  assert.equal(r.unapplied.length, 4);
});

test('normaliza: código de bloque, tipo desconocido y entradas sin cita', () => {
  const out = normalizeVerifierFindings({ findings: [{ block: '[b3] (viñeta 1)', quote: ' x ', type: 'raro', why: 'w', evidence: 'e' }, { block: 'B2', quote: '' }, 'basura'] });
  assert.deepEqual(out, [{ block: 'B3', quote: 'x', type: 'otro', why: 'w', evidence: 'e' }]);
  assert.throws(() => normalizeVerifierFindings({ findings: 'texto' }));
});

test('prompt: lleva hechos sin marcador, muestras y los bloques con su código', () => {
  const input = fixtureInput();
  const u = verifierUser({ agencyName: 'DDEC', scope: 'day', pkg: { dayLabel: 'domingo 1 de noviembre', startLabel: 'lunes 26 de octubre', endLabel: 'domingo 1 de noviembre', windowDays: 7 }, facts: { day_total: { id: 'day_total', value: 64, display: '64', label: 'menciones del día' } }, samples: input.samples, final: DRAFT });
  assert.match(u, /day_total = 64/);
  assert.match(u, /\[B3\] \(viñeta 1\) Varios usuarios/);
  assert.match(u, /TAREA: revisa cada bloque/);
});

// ------------------------------------------------------------------ ajustes del 10-dic-2026

test('frase suelta: las cinco que dejó el verificador en la muestra del 3 al 10-dic se reconocen como dependientes', () => {
  for (const s of [
    'El asunto lleva 31 días abierto.',
    'El asunto lleva 29 días abierto y registró 38 menciones esta semana, frente a 26 la semana previa.',
    'Esas publicaciones se registraron entre el jueves 26 y el lunes 30 de noviembre.',
    'Jugando Pelota Dura, Jay Fonseca y Notiséis WIPR lo cubrieron.',
    'La otra novedad fue la situación de APRODEC.',
  ]) assert.equal(dependsOnPreviousSentence(s), true, s);
  for (const s of [
    'Teleonce y Notiséis WIPR cubrieron la llegada de Jennifer Barreto.',
    'El DDEC publicó el balance del Programa de Artesanía.',
    'La gobernadora la recibió en La Fortaleza.',
  ]) assert.equal(dependsOnPreviousSentence(s), false, s);
});

test('frase suelta: fuera del modo editorial, la oración que dependía de la quitada sale con ella y el ítem vacío se retira', () => {
  const d: Draft = {
    headline: 'Titular',
    paragraph: 'Un párrafo cualquiera.',
    highlights: [],
    insights: { negative: [], neutral: ['Teleonce y Notiséis WIPR cubrieron la llegada de Jennifer Barreto y una caravana por la capital. El asunto lleva 31 días abierto.', 'El PNP celebró el fallo. Puerto Rico La Isla informó que la gobernadora lo celebró.'], positive: [] },
  };
  const r = applyVerifierFindings(d, [
    f('B3', 'Teleonce y Notiséis WIPR cubrieron la llegada de Jennifer Barreto y una caravana por la capital.'),
    f('B4', 'El PNP celebró el fallo.'),
  ], { editorial: false });
  // El primero se queda sin nada propio: sale entero. El segundo conserva la oración que se sostiene sola.
  assert.deepEqual(r.draft.insights!.neutral, ['Puerto Rico La Isla informó que la gobernadora lo celebró.']);
  assert.equal(r.unapplied.length, 0);
});

test('titular: la corrección mínima sirve solo si es otro texto, cabe y no trae cifras nuevas', () => {
  const h = 'Hernández y Emmanuelli exigen al Gobierno acudir al tribunal contra New Fortress';
  assert.equal(usableHeadlineFix('Hernández exige al Gobierno acudir al tribunal contra New Fortress.', h), 'Hernández exige al Gobierno acudir al tribunal contra New Fortress');
  assert.equal(usableHeadlineFix(h, h), null);
  assert.equal(usableHeadlineFix('', h), null);
  assert.equal(usableHeadlineFix('Hernández exige acudir al tribunal y pide $100 millones', h), null);
  assert.equal(usableHeadlineFix(Array(30).fill('palabra').join(' '), h), null);
});

test('titular: señalado, va la corrección si pasa las reglas; si no, el determinista; sin opción queda como aviso', () => {
  const d: Draft = { ...DRAFT, headline: 'Hernández y Emmanuelli exigen al Gobierno acudir al tribunal contra New Fortress' };
  const finding: VerifierFinding = { ...f('B1', d.headline), fix: 'Hernández exige al Gobierno acudir al tribunal contra New Fortress' };
  const ok = applyVerifierFindings(d, [finding], { headline: { accepts: () => true, fallback: 'Resumen del martes 8 de diciembre' } });
  assert.equal(ok.draft.headline, 'Hernández exige al Gobierno acudir al tribunal contra New Fortress');
  assert.deepEqual(ok.log.map((l) => [l.action, l.where, l.text, l.after]), [['titular_reemplazado', 'titular', d.headline, ok.draft.headline]]);
  assert.equal(ok.unapplied.length, 0);
  const rejected = applyVerifierFindings(d, [finding], { headline: { accepts: () => false, fallback: 'Resumen del martes 8 de diciembre' } });
  assert.equal(rejected.draft.headline, 'Resumen del martes 8 de diciembre');
  const noFix = applyVerifierFindings(d, [f('B1', d.headline)], { headline: { accepts: () => true, fallback: 'Resumen del martes 8 de diciembre' } });
  assert.equal(noFix.draft.headline, 'Resumen del martes 8 de diciembre');
  const legacy = applyVerifierFindings(d, [finding]);
  assert.equal(legacy.draft.headline, d.headline);
  assert.equal(legacy.unapplied.length, 1);
});

// ------------------------------------------------------------------ dentro de compose

const FINDINGS = { threads: [], week: { negative: [], neutral: [], positive: [] } };
// Borrador limpio de un correo «Primera plana» (sin cifras; la viñeta abre con su titular).
const BODY = {
  headline: 'Usuarios preguntaron por la panadería del Mes de la Manufactura',
  paragraph: 'Varios usuarios preguntaron el domingo por la panadería. Una empleada de la panadería elogió sus beneficios.',
  highlights: ['<strong>Un usuario preguntó la dirección</strong> El comentario llegó el domingo a la publicación del lunes 26.'],
  insights: { negative: [], neutral: [], positive: [] },
};
function mockLlm(handlers: Partial<Record<ComposerLlmRequest['role'], (req: ComposerLlmRequest) => unknown>>) {
  const calls: ComposerLlmRequest[] = [];
  const llm: ComposerLlm = { async invokeTool(req) { calls.push(req); const h = handlers[req.role]; if (!h) throw new Error(`sin handler para ${req.role}`); return h(req); } };
  return { llm, calls };
}
const fast = { sleep: async () => {}, backoffMs: 0, retries: 1 };

test('compose: el verificador corre al final, sobre el texto rellenado, y su hallazgo se quita y se archiva', async () => {
  const { llm, calls } = mockLlm({
    analyst: () => FINDINGS, writer: () => BODY, qa: () => ({ defects: [] }),
    verifier: () => ({ findings: [{ block: 'B2', quote: 'Una empleada de la panadería elogió sus beneficios.', type: 'persona', why: 'El comentario no dice que trabaje ahí.', evidence: '«La mejor compañía»' }] }),
  });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  assert.equal(calls.at(-1)?.role, 'verifier');
  assert.equal(calls.at(-1)?.model, 'us.anthropic.claude-opus-5-5');
  assert.match(calls.at(-1)!.user, /\[B2\] \(párrafo\) Varios usuarios preguntaron el domingo por la panadería\./);
  // La viñeta llega al verificador con su titular cerrado como una oración aparte.
  assert.match(calls.at(-1)!.user, /\[B3\] \(viñeta 1\) Un usuario preguntó la dirección\. El comentario llegó el domingo/);
  assert.equal(r.final.paragraph, 'Varios usuarios preguntaron el domingo por la panadería.');
  assert.equal(r.composition.verifier?.ran, true);
  assert.equal(r.composition.verifier?.findings.length, 1);
  assert.equal(r.composition.safetyNetLog.at(-1)?.reasons[0].type, 'verificador');
  assert.equal(r.composition.models.verifier, 'us.anthropic.claude-opus-5-5');
  assert.equal(r.ok, true);
});

test('compose: si el verificador falla, el correo sale como estaba y el fallo queda registrado', async () => {
  const { llm } = mockLlm({ analyst: () => FINDINGS, writer: () => BODY, qa: () => ({ defects: [] }) });
  const r = await compose('daily', fixtureInput(), { llm, ...fast });
  assert.equal(r.final.paragraph, 'Varios usuarios preguntaron el domingo por la panadería. Una empleada de la panadería elogió sus beneficios.');
  assert.equal(r.composition.verifier?.ran, false);
  assert.match(r.composition.errors.join(' '), /verificador:/);
  assert.equal(r.degraded, false);
});

test('compose: un perfil sin verificador no lo llama', async () => {
  const { llm, calls } = mockLlm({ analyst: () => FINDINGS, writer: () => BODY, qa: () => ({ defects: [] }) });
  const r = await compose('overview', fixtureInput(), { llm, ...fast });
  assert.equal(calls.some((c) => c.role === 'verifier'), false);
  assert.equal(r.composition.verifier, undefined);
});
