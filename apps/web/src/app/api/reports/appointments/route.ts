import { NextRequest, NextResponse } from 'next/server';
import { getDb, agencies, agencyAppointments, users } from '@eco/database';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { requireCapability } from '@/lib/auth/require-admin';
import { callerCanAccessAgencySlug } from '@/lib/agency';
import { validateAppointmentInput, type AppointmentInput } from '@/lib/reports/appointment-input';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Nombramientos de una agencia (COR-08): alta desde Configuración.
 *
 * Dar de alta una fila DISPARA el correo «[Nombramiento]» en el siguiente
 * barrido horario de `eco-weekly-report` (ver `dispatchPendingAppointments`),
 * así que el alta exige `manage_users` (solo administración) y la pantalla
 * pide confirmación. Mientras `notified_at` sea NULL el alta se puede borrar;
 * después queda como historial.
 *
 *   GET    /api/reports/appointments?agencySlug=…
 *   POST   /api/reports/appointments            { agencySlug, personName, … }
 *   DELETE /api/reports/appointments?agencySlug=…&id=…   (solo pendientes)
 */

async function resolveAgency(slug: string | null) {
  if (!slug) return { error: NextResponse.json({ error: 'agencySlug required' }, { status: 400 }) };
  const [agency] = await getDb().select().from(agencies).where(eq(agencies.slug, slug)).limit(1);
  if (!agency) return { error: NextResponse.json({ error: 'agency not found' }, { status: 404 }) };
  // La capacidad (rol) no basta: la agencia llega del cliente.
  if (!(await callerCanAccessAgencySlug(agency.slug))) {
    return { error: NextResponse.json({ error: 'agency not allowed for this user' }, { status: 403 }) };
  }
  return { agency };
}

function toJson(r: typeof agencyAppointments.$inferSelect) {
  return {
    id: r.id,
    personName: r.personName,
    position: r.position,
    predecessor: r.predecessor,
    announcedOn: r.announcedOn,
    coverageStart: r.coverageStart,
    recipients: r.recipients ?? null,
    notes: r.notes,
    photoUrl: r.photoUrl,
    notifiedAt: r.notifiedAt,
    createdAt: r.createdAt,
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_users');
  if (!auth.ok) return auth.response;
  const res = await resolveAgency(new URL(request.url).searchParams.get('agencySlug'));
  if (res.error) return res.error;

  const rows = await getDb()
    .select()
    .from(agencyAppointments)
    .where(eq(agencyAppointments.agencyId, res.agency.id))
    .orderBy(desc(agencyAppointments.createdAt))
    .limit(50);
  return NextResponse.json({
    agency: { id: res.agency.id, slug: res.agency.slug, name: res.agency.name },
    appointments: rows.map(toJson),
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_users');
  if (!auth.ok) return auth.response;

  let body: AppointmentInput & { agencySlug?: string };
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }); }

  const res = await resolveAgency(body.agencySlug ?? null);
  if (res.error) return res.error;

  const v = validateAppointmentInput(body);
  if (!v.ok) return NextResponse.json({ error: 'validation failed', details: v.errors }, { status: 400 });

  const db = getDb();
  // Un nombramiento pendiente igual (misma persona y cargo) sería un segundo
  // correo al cliente por un doble clic o un reintento.
  const pending = await db
    .select({ id: agencyAppointments.id, personName: agencyAppointments.personName, position: agencyAppointments.position })
    .from(agencyAppointments)
    .where(and(eq(agencyAppointments.agencyId, res.agency.id), isNull(agencyAppointments.notifiedAt)));
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  if (pending.some((p) => same(p.personName, v.value.personName) && same(p.position, v.value.position))) {
    return NextResponse.json({ error: 'duplicate', details: ['Ya hay un nombramiento pendiente de envío con esa persona y ese cargo.'] }, { status: 409 });
  }

  const [creator] = await db.select({ id: users.id }).from(users).where(eq(users.cognitoSub, auth.user.sub)).limit(1);
  const [row] = await db
    .insert(agencyAppointments)
    .values({ agencyId: res.agency.id, ...v.value, createdBy: creator?.id ?? null })
    .returning();
  return NextResponse.json({ appointment: toJson(row) }, { status: 201 });
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_users');
  if (!auth.ok) return auth.response;
  const sp = new URL(request.url).searchParams;
  const res = await resolveAgency(sp.get('agencySlug'));
  if (res.error) return res.error;
  const id = sp.get('id') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'id required' }, { status: 400 });

  // Solo pendientes y solo de esta agencia: lo ya enviado es historial.
  const deleted = await getDb()
    .delete(agencyAppointments)
    .where(and(
      eq(agencyAppointments.id, id),
      eq(agencyAppointments.agencyId, res.agency.id),
      isNull(agencyAppointments.notifiedAt),
    ))
    .returning({ id: agencyAppointments.id });
  if (!deleted.length) {
    return NextResponse.json({ error: 'not found or already sent' }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
