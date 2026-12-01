/** INT-02 (cierre) · muestra para revisión humana (`scripts/lib/int-02-muestra.ts`). */
import {
  blindOrder, blocksOf, compareReviewers, compareWithJudge, judgeDefectBlocks, parseFilledRows, rowRef, selectSample, summarize,
  type KeyEntry,
} from '../../../../scripts/lib/int-02-muestra';

const send = (id: string, slug: string, kind: string, day: string, hour = '10') => ({ id, slug, kind, day, sentAt: `${day}T${hour}:00:00Z` });

describe('selectSample', () => {
  const sends = [
    send('1', 'ddecpr', 'Diario', '2026-11-23'), send('2', 'ddecpr', 'Diario', '2026-11-24'), send('3', 'df', 'Diario', '2026-12-02'),
    send('4', 'df', 'Diario', '2026-12-03'), send('5', 'ddecpr', 'Semanal', '2026-11-27', '19'), send('6', 'ddecpr', 'Semanal', '2026-11-27', '20'),
    send('7', 'df', 'Semanal', '2026-11-27', '19'), send('8', 'df', 'Semanal', '2026-11-20', '19'),
  ];
  it('Diarios del rango y Semanales del viernes indicado, sin el duplicado', () => {
    const got = selectSample(sends, { from: '2026-11-24', to: '2026-12-02', weeklyDay: '2026-11-27' }).map((s) => s.id);
    expect(got.sort()).toEqual(['2', '3', '5', '7']);
  });
  it('el orden a ciegas es estable y no depende del orden de entrada', () => {
    const a = blindOrder(sends).map((s) => s.id);
    expect(blindOrder([...sends].reverse()).map((s) => s.id)).toEqual(a);
    expect([...a].sort()).toEqual(sends.map((s) => s.id).sort());
  });
});

describe('blocksOf', () => {
  it('un bloque por texto no vacío, con nombre legible y sin HTML', () => {
    const b = blocksOf({
      headline: 'El Senado citó a la secretaria', paragraph: 'Hubo <strong>64</strong> menciones.', highlights: ['Uno.', ' '],
      insights: { negative: ['Crítica.'], neutral: [], positive: ['Elogio.'] }, comparison: ['Más menciones.'],
    });
    expect(b.map((x) => [x.code, x.where, x.label])).toEqual([
      ['B1', 'titular', 'Titular'], ['B2', 'párrafo', 'Párrafo'], ['B3', 'viñeta 1', 'Viñeta 1'],
      ['B4', 'insight negative 1', 'Lo negativo 1'], ['B5', 'insight positive 1', 'Lo positivo 1'], ['B6', 'comparación 1', 'Comparación con la semana previa 1'],
    ]);
    expect(b[1].text).toBe('Hubo 64 menciones.');
    expect(b[1].html).toBe('Hubo <strong>64</strong> menciones.');
    expect(rowRef(7, 'B3')).toBe('07-B3');
  });
});

const KEY: KeyEntry[] = [
  { email: 1, id: 'a', slug: 'ddecpr', kind: 'Diario', day: '2026-11-24', blocks: [{ code: 'B1', where: 'titular', text: 't' }, { code: 'B2', where: 'párrafo', text: 'p' }, { code: 'B3', where: 'viñeta 1', text: 'v' }] },
  { email: 2, id: 'b', slug: 'df', kind: 'Semanal', day: '2026-11-27', blocks: [{ code: 'B1', where: 'titular', text: 't' }, { code: 'B2', where: 'insight negative 1', text: 'i' }] },
];
const filled = (ref: string, ans: unknown, type: unknown = null, comment: unknown = null) => ({
  Correo: 'x', Bloque: 'y', 'Texto enviado': 'z', '¿Tiene defecto? (sí / no)': ans, 'Tipo de defecto': type, Comentario: comment, ref,
});

describe('hoja llena', () => {
  const rows = parseFilledRows([
    filled('01-B1', 'no'), filled('01-B2', 'Sí', 'Cifra errada', 'son cinco'), filled('01-B3', null),
    filled('02-B1', 'si', 'Exagera o dramatiza'), filled('02-B2', null, 'Otro'), filled('', 'sí'),
  ]);
  it('lee sí / no con tolerancia; un tipo sin respuesta cuenta como defecto', () => {
    expect(rows.map((r) => [r.ref, r.defect])).toEqual([['01-B1', false], ['01-B2', true], ['01-B3', null], ['02-B1', true], ['02-B2', true]]);
  });
  it('tasa por bloque revisado, correos con defecto y cortes', () => {
    const s = summarize(rows, KEY);
    expect(s).toMatchObject({ blocks: 5, reviewed: 4, defects: 3, ratePct: 75, emails: 2, emailsReviewed: 2, emailsWithDefect: 2 });
    expect(s.byType).toEqual({ 'Cifra errada': 1, 'Exagera o dramatiza': 1, Otro: 1 });
    expect(s.byAgency).toEqual({ ddecpr: { reviewed: 2, defects: 1 }, df: { reviewed: 2, defects: 2 } });
    expect(s.byBlock).toEqual({ titular: { reviewed: 2, defects: 1 }, párrafo: { reviewed: 1, defects: 1 }, insight: { reviewed: 1, defects: 1 } });
  });
  it('sin nada revisado no hay tasa', () => {
    expect(summarize(parseFilledRows([filled('01-B1', null)]), KEY)).toMatchObject({ reviewed: 0, ratePct: null });
  });
  it('juez contra persona, bloque por bloque', () => {
    const judge = new Map([[1, { claims: [
      { section: 'B2', claim: 'c', verdict: 'falsa', why: '' }, { section: '[b1]', claim: 'c', verdict: 'exagerada', why: '' },
      { section: 'B3', claim: 'c', verdict: 'verdadera', why: '' }, { section: 'párrafo', claim: 'c', verdict: 'sin_respaldo', why: '' },
    ] }]]);
    expect(judgeDefectBlocks(judge.get(1)!, KEY[0].blocks)).toEqual({ codes: new Set(['B2', 'B1']), unmapped: 1 });
    // Correo 1: B1 persona no / juez sí; B2 los dos; B3 sin revisar. El correo 2 no tiene veredicto del juez.
    expect(compareWithJudge(rows, KEY, judge)).toMatchObject({ compared: 2, both: 1, onlyJudge: 1, onlyHuman: 0, neither: 0, recallPct: 100, precisionPct: 50, agreementPct: 50, judgeUnmapped: 1 });
  });
  it('acuerdo entre dos personas en los bloques que revisaron las dos', () => {
    const other = parseFilledRows([filled('01-B1', 'sí', 'Otro'), filled('01-B2', 'sí'), filled('02-B1', 'no')]);
    expect(compareReviewers(rows, other)).toEqual({ compared: 3, agree: 1, agreementPct: 33.3, bothDefect: 1, onlyA: 1, onlyB: 1 });
  });
});
