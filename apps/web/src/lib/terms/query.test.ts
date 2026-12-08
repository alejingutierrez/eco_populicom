/**
 * Referencia de la nube de términos recortada a la cobertura (auditoría 30
 * contra 90 días, 8-dic-2026): DF a 90 días decía «los 180 días anteriores» y
 * solo 57 tenían datos (1,615 menciones de referencia contra 7,252 del periodo).
 */
import { refWindowDays } from './query';

describe('refWindowDays', () => {
  test('sin cobertura conocida: 3x el periodo, entre 30 y 180 días', () => {
    expect(refWindowDays(1, '2026-12-08')).toEqual({ nominal: 30, effective: 30 });
    expect(refWindowDays(30, '2026-11-09')).toEqual({ nominal: 90, effective: 90 });
    expect(refWindowDays(365, '2025-12-09')).toEqual({ nominal: 180, effective: 180 });
  });

  test('DF a 90 días (cobertura desde el 15-jul, periodo desde el 10-sep): 57 días, no 180', () => {
    expect(refWindowDays(90, '2026-09-10', '2026-07-15')).toEqual({ nominal: 180, effective: 57 });
  });

  test('DF a 30 días (periodo desde el 9-nov): los 90 días caben en la cobertura', () => {
    expect(refWindowDays(30, '2026-11-09', '2026-07-15')).toEqual({ nominal: 90, effective: 90 });
  });

  test('cobertura que empieza con el periodo o después: 0 días (no hay contra qué comparar)', () => {
    expect(refWindowDays(30, '2026-07-15', '2026-07-15').effective).toBe(0);
    expect(refWindowDays(30, '2026-07-01', '2026-07-15').effective).toBe(0);
  });

  test('cobertura antigua (DDEC, ene-2025): no recorta', () => {
    expect(refWindowDays(90, '2026-09-10', '2025-01-03')).toEqual({ nominal: 180, effective: 180 });
  });
});
