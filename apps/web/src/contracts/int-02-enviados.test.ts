/** INT-02 · veredicto de un correo enviado (`scripts/int-02-enviados-check.ts`). */
import { judgeSent, type SentRow } from '../../../../scripts/lib/int-02-enviados';

const row = (over: Partial<SentRow> = {}): SentRow => ({
  slug: 'df', templateKey: 'daily-sentiment-summary', sentAt: '2026-11-23T10:00:42Z',
  final: { headline: 'El Senado citó a la secretaria', paragraph: 'El volumen bajó 18 % respecto al miércoles.', highlights: ['Jay Fonseca publicó el contrato.'] },
  warnings: [], residual: [], safetyNetLog: [], correctorRan: true, hasDraft1: true, hasDraft2: true, errors: [], ...over,
});

describe('judgeSent', () => {
  it('un correo limpio pasa', () => {
    expect(judgeSent(row())).toMatchObject({ ok: true, vetoed: [], contradictions: [], doubleSigns: [], levelWarnings: [], unarchived: [], headline: [] });
  });

  it('palabra vetada, dirección contra cifra y variación sin nivel rompen el criterio', () => {
    const v = judgeSent(row({
      final: { headline: 'El Senado arremete contra la secretaria', paragraph: 'El volumen subió -18 % respecto al miércoles.', highlights: [] },
      warnings: [{ type: 'direccion_sin_nivel', where: 'párrafo' }, { type: 'titular_largo', where: 'titular' }],
    }));
    expect(v.ok).toBe(false);
    expect(v.vetoed).toEqual(['titular: «arremete»']);
    expect(v.contradictions).toEqual(['párrafo: «-18 %»']);
    expect(v.levelWarnings).toEqual(['párrafo: direccion_sin_nivel']);
  });

  it('el signo doble se informa pero no rompe el criterio', () => {
    const v = judgeSent(row({ final: { headline: 'x', paragraph: 'El volumen bajó -18 % y cerró con 224 menciones, +62 % más que el miércoles.', highlights: [] } }));
    expect(v.doubleSigns).toEqual(['párrafo: «-18 %»', 'párrafo: «+62 %»']);
    expect(v.ok).toBe(true);
  });

  it('una corrección sin el antes o el después archivado rompe el criterio', () => {
    expect(judgeSent(row({ hasDraft2: false })).unarchived).toEqual(['corrector sin borrador antes o después']);
    // Un corrector que falló no corrigió nada: no hay después que archivar.
    expect(judgeSent(row({ hasDraft2: false, errors: ['corrector: timeout'] })).ok).toBe(true);
    expect(judgeSent(row({ safetyNetLog: [{ action: 'nivel_añadido', where: 'párrafo', text: 'antes' }] })).unarchived).toEqual(['nivel_añadido en párrafo sin texto']);
    expect(judgeSent(row({ safetyNetLog: [{ action: 'nivel_añadido', where: 'párrafo', text: 'antes', after: 'después' }, { action: 'frase_removida', where: 'párrafo', text: 'La frase.' }] })).ok).toBe(true);
    expect(judgeSent(row({ final: null })).ok).toBe(false);
  });

  it('titular sin respaldo: cuenta desde el motor 1.2.0; antes solo se informa', () => {
    const fact = (id: string, value: number) => ({ id, value, display: String(value), label: id });
    const facts = Object.fromEntries([
      fact('day_total', 14), fact('day_neg', 4), fact('week_total', 300), fact('week_neg', 90),
      fact('series_2026-11-21', 37), fact('series_2026-11-22', 14),
    ].map((f) => [f.id, f]));
    const base = {
      final: { headline: 'El domingo circularon ecos de la pugna González–Rivera Schatz sin noticias nuevas', paragraph: 'El domingo hubo 14 menciones.', highlights: [] },
      facts, window: { startYmd: '2026-11-16', endYmd: '2026-11-22', dayYmd: '2026-11-22' },
    };
    const before = judgeSent(row({ ...base, composerVersion: 'composer-1.1.0' }));
    expect(before.headline).toEqual(['ausencia_sin_respaldo «sin noticias nuevas»']);
    expect(before.headlineCounts).toBe(false);
    expect(before.ok).toBe(true);
    const after = judgeSent(row({ ...base, composerVersion: 'composer-1.2.0' }));
    expect(after.headlineCounts).toBe(true);
    expect(after.ok).toBe(false);
    // Con el día en cero menciones la ausencia tiene respaldo.
    const empty = judgeSent(row({ ...base, composerVersion: 'composer-1.2.0', facts: { ...facts, day_total: fact('day_total', 0) } }));
    expect(empty.headline).toEqual([]);
    expect(empty.ok).toBe(true);
    // Sin hechos archivados no se puede juzgar el titular.
    expect(judgeSent(row({ final: base.final, composerVersion: 'composer-1.2.0' })).headline).toEqual([]);
  });
});
