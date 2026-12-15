import { validateAppointmentInput } from './appointment-input';

/** COR-08: el alta de un nombramiento dispara un correo al cliente. */
describe('validateAppointmentInput', () => {
  // 15-dic-2026, 10:00 AM en Puerto Rico.
  const now = new Date('2026-12-15T14:00:00Z');
  const base = { personName: 'Norma Burgos', position: 'Secretaria de la Gobernación', announcedOn: '2026-12-14' };
  const errs = (input: object) => {
    const r = validateAppointmentInput(input, now);
    return r.ok ? [] : r.errors;
  };

  test('alta mínima: la cobertura arranca el día del anuncio y los vacíos quedan en null', () => {
    const r = validateAppointmentInput({ ...base, predecessor: '  ', notes: '' }, now);
    expect(r).toEqual({
      ok: true,
      value: {
        personName: 'Norma Burgos', position: 'Secretaria de la Gobernación', predecessor: null,
        announcedOn: '2026-12-14', coverageStart: '2026-12-14', recipients: null, notes: null, photoUrl: null,
      },
    });
  });

  test('nombre y cargo son obligatorios', () => {
    expect(errs({ announcedOn: '2026-12-14' })).toHaveLength(2);
  });

  test('fechas: ni inventadas, ni futuras, ni viejas', () => {
    expect(errs({ ...base, announcedOn: '2026-02-30' })).toEqual(['La fecha del nombramiento no es válida.']);
    expect(errs({ ...base, announcedOn: '2026-12-16' })).toEqual(['La fecha del nombramiento no puede ser futura.']);
    expect(errs({ ...base, announcedOn: '2026-11-01' })[0]).toMatch(/más de 30 días/);
    // «Hoy» es el día de Puerto Rico, no el de UTC: a las 02:00Z del 16 allá sigue siendo 15.
    expect(validateAppointmentInput({ ...base, announcedOn: '2026-12-15' }, new Date('2026-12-16T02:00:00Z')).ok).toBe(true);
  });

  test('la cobertura puede empezar antes del anuncio, hasta 14 días', () => {
    expect(errs({ ...base, coverageStart: '2026-12-11' })).toEqual([]);
    expect(errs({ ...base, coverageStart: '2026-12-15' })).toEqual(['El resumen no puede empezar después del nombramiento.']);
    expect(errs({ ...base, coverageStart: '2026-11-20' })[0]).toMatch(/14 días/);
  });

  test('destinatarios: limpia, quita repetidos y rechaza los mal escritos', () => {
    const r = validateAppointmentInput({ ...base, recipients: [' Ana@Cliente.gov ', 'ana@cliente.gov', ''] }, now);
    expect(r.ok && r.value.recipients).toEqual(['ana@cliente.gov']);
    expect(errs({ ...base, recipients: ['sin-arroba'] })[0]).toMatch(/mal escritas: sin-arroba/);
    expect(errs({ ...base, recipients: 'a@x.com' })).toEqual(['La lista de destinatarios no es válida.']);
    // Lista vacía = usuarios de la agencia (null), no «a nadie».
    const empty = validateAppointmentInput({ ...base, recipients: [] }, now);
    expect(empty.ok && empty.value.recipients).toBeNull();
  });

  test('la foto solo puede ser de nuestro dominio', () => {
    expect(errs({ ...base, photoUrl: 'https://citizenecho.com/appointments/norma-burgos.jpg' })).toEqual([]);
    expect(errs({ ...base, photoUrl: 'https://www.elnuevodia.com/foto.jpg?auth=abc' })).toHaveLength(1);
  });
});
