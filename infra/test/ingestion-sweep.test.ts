import { keepUnknown, rotateByDay, sweepWindow, SWEEP_MAX_DAYS } from '../lambda/ingestion/sweep';
import { planRun, resolveRunMode } from '../lambda/ingestion/run-guard';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-15T08:00:00Z');

describe('sweepWindow', () => {
  test('va de hace N días a hace 24 h', () => {
    expect(sweepWindow(NOW, 21)).toEqual({
      startDate: '2026-11-24T08:00:00.000Z',
      endDate: '2026-12-14T08:00:00.000Z',
    });
  });

  test('acota la ventana: mínimo 2 días, máximo el tope', () => {
    expect(sweepWindow(NOW, 0.5).startDate).toBe(new Date(NOW - 2 * DAY).toISOString());
    expect(sweepWindow(NOW, 400).startDate).toBe(new Date(NOW - SWEEP_MAX_DAYS * DAY).toISOString());
  });
});

describe('rotateByDay', () => {
  test('empieza cada día por una query distinta y conserva todas', () => {
    const jobs = ['a', 'b', 'c'];
    const starts = [0, 1, 2, 3].map((d) => rotateByDay(jobs, NOW + d * DAY)[0]);
    expect(new Set(starts.slice(0, 3)).size).toBe(3);
    expect(starts[3]).toBe(starts[0]);
    expect([...rotateByDay(jobs, NOW)].sort()).toEqual(jobs);
  });

  test('con una sola query no hay nada que rotar', () => {
    expect(rotateByDay(['a'], NOW)).toEqual(['a']);
  });
});

describe('keepUnknown', () => {
  test('deja solo lo que no está y descarta lo que viene sin identificador', () => {
    const mentions = [{ resourceId: 'a' }, { resourceId: 'b' }, { resourceId: '' }];
    expect(keepUnknown(mentions, new Set(['a']))).toEqual([{ resourceId: 'b' }]);
  });
});

describe('modo sweep', () => {
  test('sweepLastDays resuelve a sweep; una ventana explícita gana', () => {
    expect(resolveRunMode({ sweepLastDays: 21 })).toBe('sweep');
    expect(resolveRunMode({ sweepLastDays: 21, refreshLastHours: 48 })).toBe('sweep');
    expect(resolveRunMode({ sweepLastDays: 21, backfillStartDate: '2026-11-01T00:00:00Z' })).toBe('backfill');
    expect(resolveRunMode({ sweepLastDays: 0 })).toBe('incremental');
  });

  test('cede cuota como el refresh: pacing, tope de requests y techo', () => {
    const plan = planRun('sweep');
    expect(plan.minRequestIntervalMs).toBe(30_000);
    expect(plan.maxRequests).toBe(16);
    expect(plan.quotaCeiling).toBe(24);
  });
});
