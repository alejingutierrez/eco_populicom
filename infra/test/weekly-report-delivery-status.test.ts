import {
  canonicalQuery, listSuppressedAddresses, parseSuppressedPage, selectOurs, signGet, syncDeliveryStatus,
} from '../lambda/weekly-report/delivery-status';

/** COR-08: rebotes y quejas por destinatario, desde la lista de supresión de SES. */
describe('firma SigV4', () => {
  // Aquí solo se prueba la forma (orden, alcance, cabeceras firmadas). Que la
  // firma sea VÁLIDA se comprueba contra SES de verdad: `{"action":"sync-delivery"}`.
  const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };

  test('ordena y codifica la query', () => {
    expect(canonicalQuery({ PageSize: '1000', NextToken: 'a+b/c=(1)' })).toBe('NextToken=a%2Bb%2Fc%3D%281%29&PageSize=1000');
  });

  test('firma estable y con el alcance correcto', () => {
    const now = new Date('2015-08-30T12:36:00Z');
    const a = signGet({ host: 'email.us-east-1.amazonaws.com', path: '/v2/email/suppression/addresses', query: { PageSize: '1000' }, region: 'us-east-1', service: 'ses', credentials: creds, now });
    const b = signGet({ host: 'email.us-east-1.amazonaws.com', path: '/v2/email/suppression/addresses', query: { PageSize: '1000' }, region: 'us-east-1', service: 'ses', credentials: creds, now });
    expect(a.headers.authorization).toBe(b.headers.authorization);
    expect(a.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/ses\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(a.url).toBe('https://email.us-east-1.amazonaws.com/v2/email/suppression/addresses?PageSize=1000');
    expect(a.headers['x-amz-date']).toBe('20150830T123600Z');
  });

  test('con credenciales temporales firma también el token', () => {
    const s = signGet({ host: 'h', path: '/', query: {}, region: 'us-east-1', service: 'ses', credentials: { ...creds, sessionToken: 'TOK' } });
    expect(s.headers['x-amz-security-token']).toBe('TOK');
    expect(s.headers.authorization).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token');
  });
});

describe('lista de supresión', () => {
  test('lee la página: motivo en minúsculas, fecha epoch a ISO, descarta lo raro', () => {
    const p = parseSuppressedPage({
      SuppressedDestinationSummaries: [
        { EmailAddress: 'Ana@Cliente.gov', Reason: 'BOUNCE', LastUpdateTime: 1796464837.754 },
        { EmailAddress: 'q@x.com', Reason: 'COMPLAINT', LastUpdateTime: '2026-12-01T10:00:00Z' },
        { EmailAddress: '', Reason: 'BOUNCE' },
        { EmailAddress: 'z@x.com', Reason: 'OTRO' },
      ],
      NextToken: 'abc',
    });
    expect(p.items).toEqual([
      { email: 'ana@cliente.gov', reason: 'bounce', lastUpdateAt: new Date(1796464837754).toISOString() },
      { email: 'q@x.com', reason: 'complaint', lastUpdateAt: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(p.nextToken).toBe('abc');
  });

  test('pagina hasta agotar el token y falla con el estado si SES responde error', async () => {
    const pages = [
      { SuppressedDestinationSummaries: [{ EmailAddress: 'a@x.com', Reason: 'BOUNCE', LastUpdateTime: 1 }], NextToken: 't2' },
      { SuppressedDestinationSummaries: [{ EmailAddress: 'b@x.com', Reason: 'COMPLAINT', LastUpdateTime: 2 }] },
    ];
    const urls: string[] = [];
    const fetchImpl = async (url: string) => { urls.push(url); return { ok: true, status: 200, text: async () => JSON.stringify(pages[urls.length - 1]) }; };
    const creds = { accessKeyId: 'k', secretAccessKey: 's' };
    const all = await listSuppressedAddresses({ region: 'us-east-1', credentials: creds, fetchImpl });
    expect(all.map((a) => a.email)).toEqual(['a@x.com', 'b@x.com']);
    expect(urls[1]).toContain('NextToken=t2');

    const denied = async () => ({ ok: false, status: 403, text: async () => '{"message":"not authorized"}' });
    await expect(listSuppressedAddresses({ region: 'us-east-1', credentials: creds, fetchImpl: denied })).rejects.toThrow(/403/);
  });

  test('solo quedan las direcciones nuestras; la queja gana al rebote', () => {
    const ours = selectOurs(
      [
        { email: 'ana@cliente.gov', reason: 'bounce', lastUpdateAt: null },
        { email: 'ana@cliente.gov', reason: 'complaint', lastUpdateAt: null },
        { email: 'cliente-de-brandiq@marca.com', reason: 'bounce', lastUpdateAt: null },
      ],
      [' Ana@cliente.gov ', 'otra@x.com'],
    );
    expect(ours).toEqual([{ email: 'ana@cliente.gov', reason: 'complaint', lastUpdateAt: null }]);
  });
});

describe('syncDeliveryStatus', () => {
  function fakeClient(known: string[]) {
    const calls: Array<{ sql: string; params?: any[] }> = [];
    return {
      calls,
      query: async (sql: string, params?: any[]) => {
        calls.push({ sql, params });
        return { rows: /SELECT DISTINCT lower/.test(sql) ? known.map((email) => ({ email })) : [] };
      },
    };
  }

  test('guarda lo nuestro, borra lo que ya no está y anota la revisión', async () => {
    const c = fakeClient(['ana@cliente.gov']);
    const res = await syncDeliveryStatus(c, async () => [
      { email: 'ana@cliente.gov', reason: 'bounce', lastUpdateAt: '2026-12-05T10:00:37.754Z' },
      { email: 'ajeno@marca.com', reason: 'bounce', lastUpdateAt: null },
    ]);
    expect(res).toEqual({ ok: true, ours: 1 });
    const del = c.calls.find((x) => /DELETE FROM email_delivery_status/.test(x.sql))!;
    expect(del.params).toEqual([['ana@cliente.gov']]);
    const ins = c.calls.filter((x) => /INSERT INTO email_delivery_status/.test(x.sql));
    expect(ins).toHaveLength(1);
    expect(ins[0].params).toEqual(['ana@cliente.gov', 'bounce', '2026-12-05T10:00:37.754Z']);
    expect(c.calls.some((x) => /INSERT INTO email_delivery_sync/.test(x.sql) && /true/.test(x.sql))).toBe(true);
  });

  test('si SES falla no borra nada y deja el error anotado', async () => {
    const c = fakeClient(['ana@cliente.gov']);
    const res = await syncDeliveryStatus(c, async () => { throw new Error('SES suppression list 403: no'); });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/403/);
    expect(c.calls.some((x) => /DELETE FROM email_delivery_status/.test(x.sql))).toBe(false);
    const sync = c.calls.find((x) => /INSERT INTO email_delivery_sync/.test(x.sql))!;
    expect(sync.params![0]).toMatch(/403/);
  });
});
