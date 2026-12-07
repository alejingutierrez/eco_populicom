import { buildFactPackage, buildSustainedLevel, compose, type ComposerLlm, type ComposerLlmRequest, type OpenIssuesResult } from '@eco/shared';
import { fixtureInput } from '../../packages/shared/src/composer/test-fixtures';
import { planDailyText } from '../lambda/weekly-report/composer-mode';
import { compositionStatus, type StoredComposition } from '../lambda/weekly-report/compositions-store';
import {
  composeWithDeadline,
  draftToDailyText,
  evaluateStoredComposition,
  isSendableComposition,
  toEditorialText,
  trimGroups,
} from '../lambda/weekly-report/daily-composer';

/**
 * Orquestación del diario con el motor (WP-6) con LLM simulado: composición
 * guardada fresca / re-rellenada / vieja, plazo del motor, y caída al legacy
 * cuando Bedrock falla. Ningún camino deja el correo sin texto.
 */
const FINDINGS = {
  threads: [{ id: 't1', what: 'Usuarios preguntaron por la panadería', evidence: ['D1'], kind: 'reaccion_tardia_a_publicacion_anterior', origin_day: 'lunes 26 de octubre' }],
  week: { negative: [], neutral: [], positive: [] },
};
// Borrador de un correo «Primera plana»: sin cifras ni marcadores; la viñeta abre con su titular.
const PARAGRAPH = 'Varios usuarios preguntaron el domingo por la panadería que el DDEC destacó el lunes 26.';
const DRAFT = {
  headline: 'Comentarios tardíos a la publicación del lunes 26 dominaron el domingo',
  deck: 'Un usuario preguntó la dirección de la panadería.',
  paragraph: PARAGRAPH,
  context: '',
  highlights: ['<strong>Un usuario preguntó la dirección</strong> El comentario llegó el domingo a la publicación del lunes 26.'],
  insights: { negative: [], neutral: ['Usuarios en Facebook preguntaron por la panadería del Mes de la Manufactura.'], positive: [] },
  attention: '',
  issues: [],
  peaks: [],
};
const fast = { sleep: async () => {}, backoffMs: 0 };

function llmOk(): { llm: ComposerLlm; calls: ComposerLlmRequest[] } {
  const calls: ComposerLlmRequest[] = [];
  return {
    calls,
    llm: {
      async invokeTool(req) {
        calls.push(req);
        if (req.role === 'analyst') return FINDINGS;
        if (req.role === 'writer' || req.role === 'corrector') return DRAFT;
        if (req.role === 'verifier') return { findings: [] };
        return { defects: [] };
      },
    },
  };
}

const WINDOW = { startYmd: '2026-10-26', endYmd: '2026-11-01', prevStartYmd: '2026-10-19', prevEndYmd: '2026-10-25' };

async function storedFrom(input = fixtureInput()): Promise<StoredComposition> {
  const r = await compose('daily', input, { llm: llmOk().llm, dryRun: true, ...fast });
  return { agencyId: 'ag', reportType: 'daily', periodEnd: '2026-11-01', composerVersion: r.composition.composerVersion, composition: r.composition, status: compositionStatus(r.composition), createdAt: null };
}

describe('composición guardada vs datos del envío', () => {
  test('sin cambios: fresh, mismo texto', async () => {
    const stored = await storedFrom();
    const ev = evaluateStoredComposition(stored, fixtureInput(), WINDOW);
    expect(ev.state).toBe('fresh');
    expect(ev.final?.paragraph).toBe(PARAGRAPH);
    expect(ev.final?.deck).toBe(DRAFT.deck);
  });

  test('Primera plana: el Diario no cita cifras, así que una llegada tardía (chica o grande) no lo mueve', async () => {
    const stored = await storedFrom();
    for (const extra of [2, 40]) {
      const later = fixtureInput();
      later.dailySeries = later.dailySeries.map((d) => (d.date === '2026-11-01' ? { ...d, negative: d.negative + extra } : d));
      const ev = evaluateStoredComposition(stored, later, WINDOW);
      expect(ev.state).toBe('fresh');
      expect(ev.changed).toEqual({});
      expect(ev.final).toEqual(stored.composition.final);
    }
  });

  test('una variación del volumen no recibe el nivel: se quita, y el guardado no cita ningún hecho', async () => {
    // Antes (INT-01) el código añadía el nivel a 14 y 28 días junto a la variación.
    const withLevel = () => {
      const i = fixtureInput();
      const series = Array.from({ length: 28 }, (_, k) => ({
        date: new Date(Date.parse('2026-11-01T00:00:00Z') - k * 86_400_000).toISOString().slice(0, 10), negative: 13, neutral: 6, positive: 1,
      }));
      return { ...i, sustainedLevel: buildSustainedLevel(series, '2026-11-01') };
    };
    const bad = { ...DRAFT, paragraph: `El domingo el volumen bajó a {{day_total}} menciones. ${PARAGRAPH}` };
    const llm: ComposerLlm = {
      async invokeTool(req) {
        if (req.role === 'analyst') return FINDINGS;
        if (req.role === 'writer' || req.role === 'corrector') return bad;
        if (req.role === 'verifier') return { findings: [] };
        return { defects: [] };
      },
    };
    const r = await compose('daily', withLevel(), { llm, dryRun: true, ...fast });
    expect(r.final.paragraph).toBe(PARAGRAPH);
    expect(JSON.stringify(r.final)).not.toMatch(/14 días|28 días|%/);
    expect(r.composition.residualCodeProblems).toEqual([]);
    const stored: StoredComposition = { agencyId: 'ag', reportType: 'daily', periodEnd: '2026-11-01', composerVersion: r.composition.composerVersion, composition: r.composition, status: compositionStatus(r.composition), createdAt: null };
    const later = withLevel();
    later.dailySeries = later.dailySeries.map((d) => (d.date === '2026-11-01' ? { ...d, neutral: d.neutral + 2 } : d));
    const ev = evaluateStoredComposition(stored, later, WINDOW);
    // El marcador del borrador se quitó antes de enviar: su cifra ya no cuenta.
    expect(ev.state).toBe('fresh');
    expect(ev.final?.paragraph).toBe(PARAGRAPH);
  });

  test('otra ventana, degradada, sin fila o de un motor anterior al modo editorial: missing (se recompone)', async () => {
    const stored = await storedFrom();
    expect(evaluateStoredComposition(stored, fixtureInput(), { ...WINDOW, endYmd: '2026-11-02' }).state).toBe('missing');
    expect(evaluateStoredComposition({ ...stored, status: 'degraded' }, fixtureInput(), WINDOW).state).toBe('missing');
    expect(evaluateStoredComposition(null, fixtureInput(), WINDOW).state).toBe('missing');
    // Composición del motor 1.4.0: sin bajada, contexto, atención, asuntos ni días pico, y con cifras en la prosa.
    const legacyDraft = { headline: DRAFT.headline, paragraph: 'El domingo hubo {{day_total}} menciones.', highlights: [], insights: { negative: [], neutral: [], positive: [] } };
    const old = {
      ...stored,
      composerVersion: 'composer-1.4.0',
      composition: { ...stored.composition, composerVersion: 'composer-1.4.0', draft1Raw: legacyDraft, draft2Raw: null, final: { ...legacyDraft, paragraph: 'El domingo hubo 64 menciones.' } },
    } as StoredComposition;
    const ev = evaluateStoredComposition(old, fixtureInput(), WINDOW);
    expect(ev.state).toBe('missing');
    expect(ev.reason).toMatch(/motor anterior al modo editorial/);
    expect(planDailyText({ mode: 'agentic', dryRun: false, stored: ev.state, remainingMs: 800_000 })).toMatchObject({ text: 'composer', compose: 'now' });
  });
});

describe('plazo y fallos del motor', () => {
  test('el motor que no termina a tiempo devuelve timedOut (el caller manda el legacy)', async () => {
    const never = (() => new Promise(() => {})) as unknown as typeof compose;
    const t = await composeWithDeadline(fixtureInput(), { llm: null, dryRun: true, deadlineMs: 20, compose: never });
    expect(t).toMatchObject({ result: null, timedOut: true });
  });

  test('Bedrock caído: compose no lanza, el texto no es enviable y el plan cae al legacy', async () => {
    const down: ComposerLlm = { invokeTool: async () => { throw new Error('ThrottlingException'); } };
    const t = await composeWithDeadline(fixtureInput(), { llm: down, dryRun: true, deadlineMs: 5_000, options: fast });
    expect(t.timedOut).toBe(false);
    expect(t.result).not.toBeNull();
    expect(isSendableComposition(t.result!.composition)).toBe(false);
    expect(compositionStatus(t.result!.composition)).toBe('degraded');
    expect(t.result!.composition.errors.join(' ')).toMatch(/ThrottlingException/);
    // Con la composición degradada guardada, el envío no la usa: compone o va el legacy.
    const stored: StoredComposition = { agencyId: 'ag', reportType: 'daily', periodEnd: '2026-11-01', composerVersion: 'x', composition: t.result!.composition, status: 'degraded', createdAt: null };
    const ev = evaluateStoredComposition(stored, fixtureInput(), WINDOW);
    expect(ev.state).toBe('missing');
    expect(planDailyText({ mode: 'agentic', dryRun: false, stored: ev.state, remainingMs: 100_000 }).text).toBe('legacy');
  });

  test('motor sano: 4 o menos llamadas (analista, redactor, QA y corrector si hace falta)', async () => {
    const { llm, calls } = llmOk();
    const t = await composeWithDeadline(fixtureInput(), { llm, dryRun: true, deadlineMs: 5_000, options: fast });
    expect(isSendableComposition(t.result!.composition)).toBe(true);
    expect(calls.map((c) => c.role)).toEqual(['analyst', 'writer', 'qa', 'verifier']);
  });
});

describe('forma del texto para el render', () => {
  test('el titular va en texto plano y se recortan viñetas e insights', () => {
    const t = draftToDailyText({
      headline: 'La <strong>Fortaleza</strong>  pidió   datos',
      paragraph: ' Hubo <strong>64</strong> menciones. ',
      highlights: ['a', 'b', '', 'c', 'd', 'e'],
      insights: { negative: ['x', 'y', 'z'], neutral: [], positive: [' p '] },
    });
    expect(t.headline).toBe('La Fortaleza pidió datos');
    expect(t.paragraph).toBe('Hubo <strong>64</strong> menciones.');
    expect(t.highlights).toEqual(['a', 'b', 'c', 'd']);
    expect(t.insights).toEqual({ negative: ['x', 'y'], neutral: [], positive: ['p'] });
    // Un borrador sin los bloques editoriales (motor anterior): sin `editorial`.
    expect(t.editorial).toBeNull();
    expect(toEditorialText(t.editorial, {}, null)).toBeNull();
  });

  test('Primera plana: el texto entregable lleva bajada, contexto, atención, asuntos (en su sitio) y días pico', () => {
    const t = draftToDailyText({
      headline: 'La gobernadora firmó trece medidas', paragraph: 'P.', highlights: [], insights: { negative: [], neutral: [], positive: [] },
      deck: ' Bajada. ', context: '', attention: 'Tener a mano el informe.',
      issues: ['Salida de LUMA: quién operará la red', '', 'Convención del PNP: fecha de la primaria'],
      peaks: ['Martes 1: el Senado cita al secretario.', '  ', 'Viernes 4: la gobernadora firma las medidas.'],
    });
    expect(t.editorial).toEqual({
      deck: 'Bajada.', context: '', attention: 'Tener a mano el informe.',
      // El hueco del asunto 2 se conserva: cada línea es de SU asunto.
      issues: ['Salida de LUMA: quién operará la red', '', 'Convención del PNP: fecha de la primaria'],
      peaks: ['Martes 1: el Senado cita al secretario.', 'Viernes 4: la gobernadora firma las medidas.'],
    });
  });

  test('issueTitles queda alineado con la tabla de asuntos que se envía, aunque haya cambiado de orden', () => {
    const issue = (name: string) => ({
      id: name, name, lead: null, narrativeIds: ['n'], week: 20, prevWeek: 10, negWeek: 2, posWeek: 1, negPct: 10,
      openSince: '2026-10-20', firstEverDay: '2026-10-20', daysOpen: 13, reopened: false, lastDay: '2026-11-01', stage: 'steady', voice: null, voices: 3, score: 22,
    });
    const table = (names: string[]) => ({
      agency: { slug: 'gobernadora', name: 'Gobernadora', short: 'GOB', article: 'la' }, asOf: '2026-11-01',
      windows: { week: { from: '2026-10-26', to: '2026-11-01' }, prevWeek: { from: '2026-10-19', to: '2026-10-25' } },
      issues: names.map(issue), openCount: names.length, coverage: { weekTotal: 100, inIssues: 60, pct: 60 },
      thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
    }) as unknown as OpenIssuesResult;
    const composed = table(['González anuncia sustitución de LUMA', 'Jennifer Barreto Miss Universe 2026', 'Convención PNP']);
    // Los hechos archivados de la composición llevan el nombre de cada asunto en su etiqueta.
    const facts = buildFactPackage({ ...fixtureInput(), openIssues: composed }).facts;
    const blocks = { deck: 'Bajada.', context: '', attention: '', issues: ['Salida de LUMA: quién operará la red', '', 'Convención del PNP: fecha de la primaria'], peaks: [] };
    // Misma tabla al enviar: mismos índices, null donde no hay texto.
    expect(toEditorialText(blocks, facts, composed)).toEqual({
      deck: 'Bajada.', context: null, attention: null,
      issueTitles: ['Salida de LUMA: quién operará la red', null, 'Convención del PNP: fecha de la primaria'],
      peaks: [],
    });
    // Entre las 4 y las 6 AM la tabla cambió: entró un asunto y los otros se movieron.
    const sent = table(['Convención PNP', 'Asunto que entró tarde', 'González anuncia sustitución de LUMA']);
    expect(toEditorialText(blocks, facts, sent)?.issueTitles).toEqual(['Convención del PNP: fecha de la primaria', null, 'Salida de LUMA: quién operará la red']);
    // Sin tabla (la carga falló): sin títulos.
    expect(toEditorialText(blocks, facts, null)?.issueTitles).toEqual([]);
  });

  test('trimGroups corta por el final y conserva la numeración', () => {
    const s = fixtureInput().samples;
    const cut = trimGroups(s, 2);
    expect(cut.today.map((x) => x.sid)).toEqual(['D1', 'D2']);
    expect(cut.negative).toHaveLength(1);
  });
});
