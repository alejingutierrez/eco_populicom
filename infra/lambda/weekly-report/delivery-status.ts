/**
 * Estado de entrega de los correos (COR-08): rebotes y quejas por destinatario.
 *
 * SES ya lleva la cuenta: cuando una dirección rebota de forma definitiva o
 * marca un correo como spam, entra en la LISTA DE SUPRESIÓN de la cuenta y SES
 * deja de entregarle (acepta el envío y lo descarta en silencio). Esa lista es
 * la fuente: no hace falta montar un canal de eventos aparte.
 *
 * El barrido horario de `eco-weekly-report` copia a `email_delivery_status`
 * las direcciones suprimidas QUE SON NUESTRAS (destinatarios de reportes,
 * usuarios, reglas de alerta, nombramientos). La cuenta de SES la comparte
 * BrandIQ: sus direcciones no se guardan aquí.
 *
 * La lista solo existe en la API v2 de SES y el repo trae el SDK v1
 * (`@aws-sdk/client-ses`), así que la llamada va firmada a mano (SigV4) con
 * las credenciales del rol del lambda.
 */
import { createHash, createHmac } from 'node:crypto';

export type DeliveryReason = 'bounce' | 'complaint';

export interface SuppressedAddress {
  email: string;
  reason: DeliveryReason;
  /** Última vez que SES actualizó la entrada (ISO), si la dio. */
  lastUpdateAt: string | null;
}

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

// ---------------------------------------------------------------------------
// Firma SigV4 de un GET (sin cuerpo)
// ---------------------------------------------------------------------------

const sha256Hex = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key: Buffer | string, s: string): Buffer => createHmac('sha256', key).update(s, 'utf8').digest();

/** RFC 3986: encodeURIComponent deja pasar !*'() y SigV4 los quiere codificados. */
const rfc3986 = (s: string): string =>
  encodeURIComponent(s).replace(/[!*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(params[k])}`)
    .join('&');
}

export function signGet(input: {
  host: string;
  path: string;
  query: Record<string, string>;
  region: string;
  service: string;
  credentials: AwsCredentials;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const qs = canonicalQuery(input.query);
  const payloadHash = sha256Hex('');

  const headers: Record<string, string> = {
    host: input.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (input.credentials.sessionToken) headers['x-amz-security-token'] = input.credentials.sessionToken;

  const signedNames = Object.keys(headers).sort();
  const canonicalHeaders = signedNames.map((h) => `${h}:${headers[h]}\n`).join('');
  const signedHeaders = signedNames.join(';');
  const canonicalRequest = ['GET', input.path, qs, canonicalHeaders, signedHeaders, payloadHash].join('\n');

  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${input.credentials.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, input.region), input.service), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  headers.authorization =
    `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { url: `https://${input.host}${input.path}${qs ? `?${qs}` : ''}`, headers };
}

// ---------------------------------------------------------------------------
// Lectura de la lista de supresión
// ---------------------------------------------------------------------------

type FetchLike = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>;
}>;

const MAX_PAGES = 20;

export function parseSuppressedPage(body: any): { items: SuppressedAddress[]; nextToken: string | null } {
  const list = Array.isArray(body?.SuppressedDestinationSummaries) ? body.SuppressedDestinationSummaries : [];
  const items: SuppressedAddress[] = [];
  for (const s of list) {
    const email = typeof s?.EmailAddress === 'string' ? s.EmailAddress.trim().toLowerCase() : '';
    const reason = s?.Reason === 'BOUNCE' ? 'bounce' : s?.Reason === 'COMPLAINT' ? 'complaint' : null;
    if (!email || !reason) continue;
    // La API REST da la fecha en segundos epoch (número); se acepta también ISO.
    const t = s.LastUpdateTime;
    const ms = typeof t === 'number' ? t * 1000 : typeof t === 'string' ? Date.parse(t) : NaN;
    items.push({ email, reason, lastUpdateAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null });
  }
  return { items, nextToken: typeof body?.NextToken === 'string' && body.NextToken ? body.NextToken : null };
}

export async function listSuppressedAddresses(opts: {
  region: string;
  credentials: AwsCredentials;
  fetchImpl?: FetchLike;
}): Promise<SuppressedAddress[]> {
  const doFetch: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init) as any);
  const host = `email.${opts.region}.amazonaws.com`;
  const out: SuppressedAddress[] = [];
  let nextToken: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { PageSize: '1000' };
    if (nextToken) query.NextToken = nextToken;
    const { url, headers } = signGet({
      host, path: '/v2/email/suppression/addresses', query,
      region: opts.region, service: 'ses', credentials: opts.credentials,
    });
    const res = await doFetch(url, { method: 'GET', headers });
    const text = await res.text();
    if (!res.ok) throw new Error(`SES suppression list ${res.status}: ${text.slice(0, 200)}`);
    const parsed = parseSuppressedPage(JSON.parse(text));
    out.push(...parsed.items);
    nextToken = parsed.nextToken;
    if (!nextToken) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sincronización con la base
// ---------------------------------------------------------------------------

/** De lo suprimido en la cuenta, solo lo que es de ECO. Queja gana a rebote. */
export function selectOurs(suppressed: SuppressedAddress[], known: Iterable<string>): SuppressedAddress[] {
  const ours = new Set<string>();
  for (const k of known) if (k) ours.add(k.trim().toLowerCase());
  const byEmail = new Map<string, SuppressedAddress>();
  for (const s of suppressed) {
    if (!ours.has(s.email)) continue;
    const prev = byEmail.get(s.email);
    if (!prev || (prev.reason === 'bounce' && s.reason === 'complaint')) byEmail.set(s.email, s);
  }
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

export const DELIVERY_STATUS_DDL = [
  `CREATE TABLE IF NOT EXISTS email_delivery_status (
     email VARCHAR(320) PRIMARY KEY,
     reason VARCHAR(16) NOT NULL,
     last_update_at TIMESTAMPTZ,
     synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   );`,
  // Una sola fila (id = 1): cuándo se revisó la lista por última vez y si falló.
  `CREATE TABLE IF NOT EXISTS email_delivery_sync (
     id SMALLINT PRIMARY KEY,
     synced_at TIMESTAMPTZ NOT NULL,
     ok BOOLEAN NOT NULL,
     ours INTEGER NOT NULL DEFAULT 0,
     error TEXT
   );`,
];

/** Todas las direcciones a las que ECO le escribe a alguien. */
export const KNOWN_ADDRESSES_SQL = `
  SELECT DISTINCT lower(trim(e)) AS email FROM (
    SELECT jsonb_array_elements_text(recipients) AS e FROM report_configs WHERE jsonb_typeof(recipients) = 'array'
    UNION ALL
    SELECT jsonb_array_elements_text(weekly_recipients) FROM report_configs WHERE jsonb_typeof(weekly_recipients) = 'array'
    UNION ALL
    SELECT jsonb_array_elements_text(notify_emails) FROM alert_rules WHERE jsonb_typeof(notify_emails) = 'array'
    UNION ALL
    SELECT jsonb_array_elements_text(recipients) FROM agency_appointments WHERE jsonb_typeof(recipients) = 'array'
    UNION ALL
    SELECT email FROM users
  ) t
  WHERE e IS NOT NULL AND trim(e) <> ''`;

export async function syncDeliveryStatus(
  client: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> },
  list: () => Promise<SuppressedAddress[]>,
): Promise<{ ok: boolean; ours: number; error?: string }> {
  for (const ddl of DELIVERY_STATUS_DDL) await client.query(ddl);
  try {
    const suppressed = await list();
    const known = (await client.query(KNOWN_ADDRESSES_SQL)).rows.map((r) => String(r.email));
    const ours = selectOurs(suppressed, known);
    // Lo que ya no está suprimido (o ya no es nuestro) sale de la tabla.
    await client.query(`DELETE FROM email_delivery_status WHERE NOT (email = ANY($1::text[]))`, [ours.map((o) => o.email)]);
    for (const o of ours) {
      await client.query(
        `INSERT INTO email_delivery_status (email, reason, last_update_at, synced_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (email) DO UPDATE
           SET reason = EXCLUDED.reason, last_update_at = EXCLUDED.last_update_at, synced_at = NOW()`,
        [o.email, o.reason, o.lastUpdateAt],
      );
    }
    await client.query(
      `INSERT INTO email_delivery_sync (id, synced_at, ok, ours, error) VALUES (1, NOW(), true, $1, NULL)
       ON CONFLICT (id) DO UPDATE SET synced_at = NOW(), ok = true, ours = EXCLUDED.ours, error = NULL`,
      [ours.length],
    );
    return { ok: true, ours: ours.length };
  } catch (err: any) {
    // Si la lectura falla NO se toca lo guardado: un error de permisos no puede
    // borrar los rebotes que ya se conocían. Solo se anota el fallo.
    const msg = String(err?.message ?? err).slice(0, 500);
    await client.query(
      `INSERT INTO email_delivery_sync (id, synced_at, ok, ours, error) VALUES (1, NOW(), false, 0, $1)
       ON CONFLICT (id) DO UPDATE SET synced_at = NOW(), ok = false, error = EXCLUDED.error`,
      [msg],
    ).catch(() => undefined);
    return { ok: false, ours: 0, error: msg };
  }
}
