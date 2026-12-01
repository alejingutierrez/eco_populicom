/**
 * Chequeos por código del cuerpo (INT-02, cierre). Los textos salen de correos
 * enviados del 24 al 30-nov-2026 que la muestra revisada marcó. Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/composer/body-check.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyClaimDefects, enforceBodyClaims, issueNameTokens, namesIssue, type BodyCheckContext } from './body-check';
import type { Draft, Fact } from './types';

const fact = (id: string, value: number, label = ''): Fact => ({ id, value, display: `${value}`, label });
const issue = (n: number, name: string, week: number, negPct: number): Fact[] => [
  fact(`issue_${n}_days_open`, 32, `días que lleva abierto el asunto «${name}» (desde el jueves 29 de octubre)`),
  fact(`issue_${n}_week`, week, `menciones de los últimos 7 días del asunto «${name}»`),
  fact(`issue_${n}_neg_pct`, negPct, `% de negativas entre las menciones de los últimos 7 días del asunto «${name}»`),
];
const ctxOf = (facts: Fact[], scope: 'day' | 'period' = 'day'): BodyCheckContext => ({ facts: Object.fromEntries(facts.map((f) => [f.id, f])), scope });
const draft = (d: Partial<Draft>): Draft => ({ headline: 'Titular', paragraph: 'Párrafo.', highlights: [], ...d });
const types = (d: Draft, ctx: BodyCheckContext) => bodyClaimDefects(d, ctx).map((x) => `${x.where}:${x.type}`);

const NFE = issue(1, 'Demanda gobierno a NFE gas natural', 79, 9);

test('asunto sin nombre: las cifras de un asunto pegadas a otro hecho', () => {
  const ctx = ctxOf(NFE);
  const d = draft({ highlights: ['El Tribunal Supremo declaró nula la extensión del contrato de LUMA Energy el miércoles 25, en votación 5 a 4. El asunto lleva {{issue_1_days_open}} días abierto con {{issue_1_week}} menciones esta semana y {{issue_1_neg_pct}} de negatividad.'] });
  assert.deepEqual(types(d, ctx), ['viñeta 1:asunto_sin_nombre']);
  const r = enforceBodyClaims(d, ctx);
  assert.equal(r.draft.highlights[0], 'El Tribunal Supremo declaró nula la extensión del contrato de LUMA Energy el miércoles 25, en votación 5 a 4.');
  assert.equal(r.log[0].action, 'frase_removida');
  assert.deepEqual(bodyClaimDefects(r.draft, ctx), []);
});

test('asunto sin nombre: nombrarlo o parafrasearlo basta', () => {
  const ctx = ctxOf([...NFE, ...issue(2, 'Inversión AbbVie Barceloneta Puerto Rico', 18, 0), ...issue(3, 'Confianza gobernadora en Suzanne Roig', 150, 53)]);
  assert.deepEqual(types(draft({ highlights: [
    'Por separado, el asunto de la demanda del gobierno a NFE por gas natural lleva {{issue_1_days_open}} días abierto.',
    'El anuncio de AbbVie lleva {{issue_2_days_open}} días abierto con {{issue_2_week}} menciones.',
    'El caso Roig sumó {{issue_3_week}} menciones.',
  ] }), ctx), []);
  // «gobernadora» no identifica el asunto: la pugna con Rivera Schatz no es el asunto de Roig.
  assert.deepEqual(types(draft({ paragraph: 'La pugna de la gobernadora con Rivera Schatz acumula {{issue_3_week}} menciones en siete días.' }), ctx), ['párrafo:asunto_sin_nombre']);
});

test('palabras del nombre: sin artículos ni la agencia; raíces de cinco letras', () => {
  assert.deepEqual(issueNameTokens('Demanda gobierno a NFE gas natural'), ['demanda', 'nfe', 'gas', 'natural']);
  assert.equal(namesIssue('El PFEI archivó la querella', 'PFEI archiva querella Domenech contra Negrón'), true);
  assert.equal(namesIssue('El Supremo anuló el contrato', 'Demanda gobierno a NFE gas natural'), false);
});

test('dominio sin respaldo: «la mayor parte de la negatividad» sin una cifra que pase de la mitad', () => {
  const base = [fact('week_neg', 42), fact('day_neg', 10), ...issue(1, 'PFEI archiva querella Domenech contra Negrón', 17, 6), fact('topic_1_neg', 12), fact('topic_2_neg', 30)];
  const ctx = ctxOf(base);
  // DDEC, 26 y 27-nov: el asunto tenía 1 negativa de 42.
  assert.deepEqual(types(draft({ highlights: ['El archivo de la querella de Domenech contra Negrón concentró la mayor parte de la negatividad de la semana, con {{issue_1_week}} menciones.'] }), ctx), ['viñeta 1:dominio_sin_respaldo']);
  assert.deepEqual(types(draft({ highlights: ['El caso Domenech-Negrón generó el mayor volumen de menciones negativas de la semana.'] }), ctx), ['viñeta 1:dominio_sin_respaldo']);
  // 12 de 42 no es la mayor parte; 30 de 42 sí.
  assert.deepEqual(types(draft({ highlights: ['Las críticas concentran la mayor parte de la negatividad, con {{topic_1_neg}} menciones negativas.'] }), ctx), ['viñeta 1:dominio_sin_respaldo']);
  assert.deepEqual(types(draft({ highlights: ['Las críticas concentran la mayor parte de la negatividad, con {{topic_2_neg}} menciones negativas.'] }), ctx), []);
  // Las positivas no tienen desglose por tema: no se puede respaldar.
  assert.deepEqual(types(draft({ highlights: ['El fallo concentró la mayor parte de las menciones positivas del día.'] }), ctx), ['viñeta 1:dominio_sin_respaldo']);
  // Sin cuantificador no hay defecto.
  assert.deepEqual(types(draft({ highlights: ['El archivo de la querella fue uno de los temas con críticas de la semana.'] }), ctx), []);
});

test('dominio: la red quita solo la oración que lo afirma', () => {
  const ctx = ctxOf([fact('week_neg', 42)]);
  const d = draft({ paragraph: 'El lunes se archivó la querella. Ese caso generó el mayor volumen de menciones negativas de la semana. El Vocero lo cubrió.' });
  const r = enforceBodyClaims(d, ctx);
  assert.equal(r.draft.paragraph, 'El lunes se archivó la querella. El Vocero lo cubrió.');
  assert.equal(r.log.length, 1);
  assert.equal(r.draft.headline, 'Titular');
});

test('marcador como monto: un conteo no es dinero (DF, 27-nov)', () => {
  const ctx = ctxOf(issue(3, 'ASUME revocación pasaportes deudores', 22, 0));
  const d = draft({ highlights: [
    'ASUME anunció la revocación de pasaportes a personas con deudas de más de {{issue_3_week}} mil dólares en pensiones.',
    'El asunto de la revocación de pasaportes de ASUME sumó {{issue_3_week}} menciones.',
  ] });
  assert.deepEqual(types(d, ctx), ['viñeta 1:marcador_como_monto']);
  assert.equal(enforceBodyClaims(d, ctx).draft.highlights[0], '');
});

test('sin defectos devuelve el mismo borrador', () => {
  const d = draft({ paragraph: 'El lunes hubo {{day_total}} menciones.' });
  const r = enforceBodyClaims(d, ctxOf([fact('day_total', 10)]));
  assert.equal(r.draft, d);
  assert.deepEqual(r.log, []);
});
