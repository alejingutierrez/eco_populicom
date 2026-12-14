import { recipientsFor } from '../lambda/weekly-report/recipients';

/** COR-07: cada tipo de correo resuelve su propia lista. */
describe('recipientsFor', () => {
  const daily = ['a@x.com', 'b@x.com'];

  test('sin lista propia, el Semanal va a la del Diario', () => {
    expect(recipientsFor({ recipients: daily, weekly_recipients: null }, 'weekly')).toEqual(daily);
    expect(recipientsFor({ recipients: daily }, 'weekly')).toEqual(daily);
  });

  test('con lista propia, cada tipo usa la suya', () => {
    const cfg = { recipients: daily, weekly_recipients: ['a@x.com', 'ext@cliente.gov'] };
    expect(recipientsFor(cfg, 'daily')).toEqual(daily);
    expect(recipientsFor(cfg, 'weekly')).toEqual(['a@x.com', 'ext@cliente.gov']);
  });

  test('lista propia vacía = el Semanal no se envía (no cae a la del Diario)', () => {
    expect(recipientsFor({ recipients: daily, weekly_recipients: [] }, 'weekly')).toEqual([]);
  });

  test('Diario vacío con Semanal lleno: el Semanal conserva su lista', () => {
    const cfg = { recipients: [], weekly_recipients: ['ext@cliente.gov'] };
    expect(recipientsFor(cfg, 'daily')).toEqual([]);
    expect(recipientsFor(cfg, 'weekly')).toEqual(['ext@cliente.gov']);
  });

  test('limpia vacíos, no-texto y repetidos sin distinguir mayúsculas', () => {
    expect(recipientsFor({ recipients: [' a@x.com ', 'A@x.com', '', 3, null] }, 'daily')).toEqual(['a@x.com']);
    expect(recipientsFor({ recipients: 'no-es-lista' }, 'daily')).toEqual([]);
  });
});
