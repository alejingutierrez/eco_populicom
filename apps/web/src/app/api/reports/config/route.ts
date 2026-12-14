import { NextRequest, NextResponse } from 'next/server';
import { getDb, agencies, reportConfigs, users } from '@eco/database';
import { eq, sql } from 'drizzle-orm';
import { requireCapability } from '@/lib/auth/require-admin';
import { callerCanAccessAgencySlug } from '@/lib/agency';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const KNOWN_TIMEZONES = new Set([
  'America/Bogota', 'America/Puerto_Rico', 'America/New_York',
  'America/Mexico_City', 'America/Lima', 'America/Santiago',
  'America/Argentina/Buenos_Aires', 'UTC',
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ConfigBody {
  agencyId?: string;
  agencySlug?: string;
  isActive?: boolean;
  sendHourLocal?: number;
  timezone?: string;
  templateKey?: string;
  recipients?: string[];
  /** Lista propia del Semanal. `null` = el Semanal va a la lista del Diario. Ausente = no se toca. */
  weeklyRecipients?: string[] | null;
  fromEmail?: string;
  fromName?: string;
  /** Correo semanal comparativo (viernes por default). */
  weeklyEnabled?: boolean;
  /** Día local de envío del semanal — convención JS getDay (0=dom … 6=sáb). */
  weeklySendDow?: number;
  /** Hora local (0–23) del semanal, independiente del diario. */
  weeklySendHourLocal?: number;
}

/** Acepta el key vigente y el histórico; siempre se persiste el vigente.
 *  ('weekly-sentiment-summary' era el nombre original del template del
 *  reporte DIARIO — el self-heal del lambda lo migró en jul 2026.) */
const TEMPLATE_KEYS = new Set(['daily-sentiment-summary', 'weekly-sentiment-summary']);

function normalizeTemplateKey(key: string): string {
  return key === 'weekly-sentiment-summary' ? 'daily-sentiment-summary' : key;
}

/** GET /api/reports/config?agencyId=uuid  OR  ?agencySlug=ddecpr */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_templates');
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const agencyId = searchParams.get('agencyId');
  const agencySlug = searchParams.get('agencySlug');
  if (!agencyId && !agencySlug) {
    return NextResponse.json({ error: 'agencyId or agencySlug required' }, { status: 400 });
  }

  const db = getDb();

  // Resolvemos agencia
  const agencyRow = agencyId
    ? await db.select().from(agencies).where(eq(agencies.id, agencyId)).limit(1)
    : await db.select().from(agencies).where(eq(agencies.slug, agencySlug!)).limit(1);

  if (!agencyRow.length) return NextResponse.json({ error: 'agency not found' }, { status: 404 });
  const agency = agencyRow[0];
  // La capacidad (rol) no basta: la agencia llega del cliente.
  if (!(await callerCanAccessAgencySlug(agency.slug))) {
    return NextResponse.json({ error: 'agency not allowed for this user' }, { status: 403 });
  }

  const cfgRow = await db.select().from(reportConfigs).where(eq(reportConfigs.agencyId, agency.id)).limit(1);
  const cfg = cfgRow[0] ?? null;

  return NextResponse.json({
    agency: { id: agency.id, slug: agency.slug, name: agency.name },
    config: cfg ? {
      agencyId: cfg.agencyId,
      isActive: cfg.isActive,
      sendHourLocal: cfg.sendHourLocal,
      timezone: cfg.timezone,
      templateKey: normalizeTemplateKey(cfg.templateKey),
      recipients: cfg.recipients ?? [],
      weeklyRecipients: cfg.weeklyRecipients ?? null,
      fromEmail: cfg.fromEmail,
      fromName: cfg.fromName,
      weeklyEnabled: cfg.weeklyEnabled,
      weeklySendDow: cfg.weeklySendDow,
      weeklySendHourLocal: cfg.weeklySendHourLocal,
      updatedAt: cfg.updatedAt,
    } : null,
  });
}

/** PUT /api/reports/config  (crea o actualiza) */
export async function PUT(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_templates');
  if (!auth.ok) return auth.response;

  let body: ConfigBody;
  try { body = (await request.json()) as ConfigBody; }
  catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }); }

  // Resolver agency
  const db = getDb();
  let agencyRow;
  if (body.agencyId) {
    agencyRow = await db.select().from(agencies).where(eq(agencies.id, body.agencyId)).limit(1);
  } else if (body.agencySlug) {
    agencyRow = await db.select().from(agencies).where(eq(agencies.slug, body.agencySlug)).limit(1);
  } else {
    return NextResponse.json({ error: 'agencyId or agencySlug required' }, { status: 400 });
  }
  if (!agencyRow?.length) return NextResponse.json({ error: 'agency not found' }, { status: 404 });
  const agency = agencyRow[0];
  if (!(await callerCanAccessAgencySlug(agency.slug))) {
    return NextResponse.json({ error: 'agency not allowed for this user' }, { status: 403 });
  }

  // Validación
  const errors: string[] = [];
  if (body.sendHourLocal != null && (!Number.isInteger(body.sendHourLocal) || body.sendHourLocal < 0 || body.sendHourLocal > 23)) {
    errors.push('sendHourLocal must be integer 0–23');
  }
  if (body.timezone && !KNOWN_TIMEZONES.has(body.timezone)) {
    errors.push(`timezone must be one of: ${[...KNOWN_TIMEZONES].join(', ')}`);
  }
  if (body.recipients) {
    if (!Array.isArray(body.recipients)) errors.push('recipients must be an array');
    else {
      if (body.recipients.length > 20) errors.push('recipients limit is 20');
      for (const e of body.recipients) {
        if (typeof e !== 'string' || !EMAIL_REGEX.test(e)) errors.push(`invalid email: ${e}`);
      }
    }
  }
  if (body.weeklyRecipients != null) {
    if (!Array.isArray(body.weeklyRecipients)) errors.push('weeklyRecipients must be an array or null');
    else {
      if (body.weeklyRecipients.length > 20) errors.push('weeklyRecipients limit is 20');
      for (const e of body.weeklyRecipients) {
        if (typeof e !== 'string' || !EMAIL_REGEX.test(e)) errors.push(`invalid email: ${e}`);
      }
    }
  }
  if (body.fromEmail && !EMAIL_REGEX.test(body.fromEmail)) errors.push('fromEmail invalid');
  if (body.fromName && body.fromName.length > 120) errors.push('fromName too long');
  if (body.templateKey && !TEMPLATE_KEYS.has(body.templateKey)) {
    errors.push('unknown templateKey');
  }
  if (body.weeklySendDow != null && (!Number.isInteger(body.weeklySendDow) || body.weeklySendDow < 0 || body.weeklySendDow > 6)) {
    errors.push('weeklySendDow must be integer 0–6');
  }
  if (body.weeklySendHourLocal != null && (!Number.isInteger(body.weeklySendHourLocal) || body.weeklySendHourLocal < 0 || body.weeklySendHourLocal > 23)) {
    errors.push('weeklySendHourLocal must be integer 0–23');
  }
  if (errors.length) return NextResponse.json({ error: 'validation', details: errors }, { status: 422 });

  // Quién guarda (updated_by). COR-07: sin fila en `users` no se guarda, para
  // que ningún cambio hecho en pantalla quede sin autor.
  let updatedByUuid: string | null = null;
  if (auth.user.email) {
    const u = await db.select().from(users).where(eq(users.email, auth.user.email)).limit(1);
    updatedByUuid = u[0]?.id ?? null;
  }
  if (!updatedByUuid) {
    return NextResponse.json({ error: 'Tu usuario todavía no está registrado en la plataforma. Cierra sesión, vuelve a entrar e inténtalo de nuevo.' }, { status: 409 });
  }

  // Upsert
  const now = new Date();
  const existing = await db.select().from(reportConfigs).where(eq(reportConfigs.agencyId, agency.id)).limit(1);
  if (existing.length) {
    await db.update(reportConfigs)
      .set({
        ...(body.isActive != null && { isActive: body.isActive }),
        ...(body.sendHourLocal != null && { sendHourLocal: body.sendHourLocal }),
        ...(body.timezone && { timezone: body.timezone }),
        ...(body.templateKey && { templateKey: normalizeTemplateKey(body.templateKey) }),
        ...(body.recipients && { recipients: body.recipients }),
        ...(body.weeklyRecipients !== undefined && { weeklyRecipients: body.weeklyRecipients }),
        ...(body.fromEmail && { fromEmail: body.fromEmail }),
        ...(body.fromName && { fromName: body.fromName }),
        ...(body.weeklyEnabled != null && { weeklyEnabled: body.weeklyEnabled }),
        ...(body.weeklySendDow != null && { weeklySendDow: body.weeklySendDow }),
        ...(body.weeklySendHourLocal != null && { weeklySendHourLocal: body.weeklySendHourLocal }),
        updatedBy: updatedByUuid,
        updatedAt: now,
      })
      .where(eq(reportConfigs.agencyId, agency.id));
  } else {
    await db.insert(reportConfigs).values({
      agencyId: agency.id,
      isActive: body.isActive ?? true,
      sendHourLocal: body.sendHourLocal ?? 6,
      timezone: body.timezone ?? 'America/Puerto_Rico',
      templateKey: normalizeTemplateKey(body.templateKey ?? 'daily-sentiment-summary'),
      recipients: body.recipients ?? [],
      weeklyRecipients: body.weeklyRecipients ?? null,
      fromEmail: body.fromEmail ?? 'agutierrez@populicom.com',
      fromName: body.fromName ?? 'Radar by Citizen Echo',
      weeklyEnabled: body.weeklyEnabled ?? true,
      weeklySendDow: body.weeklySendDow ?? 5,
      weeklySendHourLocal: body.weeklySendHourLocal ?? 15,
      updatedBy: updatedByUuid,
      createdAt: now,
      updatedAt: now,
    });
  }

  const freshRow = await db.select().from(reportConfigs).where(eq(reportConfigs.agencyId, agency.id)).limit(1);
  const fresh = freshRow[0]!;

  console.log(`[reports/config] updated by ${auth.user.email} · agency=${agency.slug}`);

  return NextResponse.json({
    agency: { id: agency.id, slug: agency.slug, name: agency.name },
    config: {
      agencyId: fresh.agencyId,
      isActive: fresh.isActive,
      sendHourLocal: fresh.sendHourLocal,
      timezone: fresh.timezone,
      templateKey: normalizeTemplateKey(fresh.templateKey),
      recipients: fresh.recipients ?? [],
      weeklyRecipients: fresh.weeklyRecipients ?? null,
      fromEmail: fresh.fromEmail,
      fromName: fresh.fromName,
      weeklyEnabled: fresh.weeklyEnabled,
      weeklySendDow: fresh.weeklySendDow,
      weeklySendHourLocal: fresh.weeklySendHourLocal,
      updatedAt: fresh.updatedAt,
    },
  });
}
