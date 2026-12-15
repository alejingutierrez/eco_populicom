import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPool, agencies } from '@eco/database';
import { eq } from 'drizzle-orm';
import { requireCapability } from '@/lib/auth/require-admin';
import { callerCanAccessAgencySlug } from '@/lib/agency';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/reports/delivery?agencySlug=…  (COR-08)
 *
 * Direcciones de ESTA agencia (destinatarios del Diario y del Semanal, reglas
 * de alerta, nombramientos y sus usuarios) a las que el correo ya no les
 * llega: rebotaron de forma definitiva o marcaron un correo como spam. La
 * tabla `email_delivery_status` la llena cada hora `eco-weekly-report` desde
 * la lista de supresión de SES.
 */
const SQL = `
  WITH ours AS (
    SELECT DISTINCT lower(trim(e)) AS email FROM (
      SELECT jsonb_array_elements_text(recipients) AS e FROM report_configs
       WHERE agency_id = $1 AND jsonb_typeof(recipients) = 'array'
      UNION ALL
      SELECT jsonb_array_elements_text(weekly_recipients) FROM report_configs
       WHERE agency_id = $1 AND jsonb_typeof(weekly_recipients) = 'array'
      UNION ALL
      SELECT jsonb_array_elements_text(notify_emails) FROM alert_rules
       WHERE agency_id = $1 AND jsonb_typeof(notify_emails) = 'array'
      UNION ALL
      SELECT jsonb_array_elements_text(recipients) FROM agency_appointments
       WHERE agency_id = $1 AND jsonb_typeof(recipients) = 'array'
      UNION ALL
      SELECT u.email FROM users u
       WHERE u.agency_id = $1
          OR EXISTS (SELECT 1 FROM user_agencies ua WHERE ua.user_id = u.id AND ua.agency_id = $1)
    ) t WHERE e IS NOT NULL
  )
  SELECT s.email, s.reason, s.last_update_at
    FROM email_delivery_status s
    JOIN ours o ON o.email = s.email
   ORDER BY s.last_update_at DESC NULLS LAST, s.email`;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await requireCapability('manage_templates');
  if (!auth.ok) return auth.response;

  const slug = new URL(request.url).searchParams.get('agencySlug');
  if (!slug) return NextResponse.json({ error: 'agencySlug required' }, { status: 400 });
  const [agency] = await getDb().select().from(agencies).where(eq(agencies.slug, slug)).limit(1);
  if (!agency) return NextResponse.json({ error: 'agency not found' }, { status: 404 });
  if (!(await callerCanAccessAgencySlug(agency.slug))) {
    return NextResponse.json({ error: 'agency not allowed for this user' }, { status: 403 });
  }

  const pool = getPool();
  try {
    const [rows, sync] = await Promise.all([
      pool.query(SQL, [agency.id]),
      pool.query(`SELECT synced_at, ok, error FROM email_delivery_sync WHERE id = 1`),
    ]);
    const s = sync.rows[0] ?? null;
    return NextResponse.json({
      // `checked: false` = todavía no hay ninguna revisión: «sin rebotes» no se puede afirmar.
      checked: !!s,
      lastSync: s ? { at: s.synced_at, ok: s.ok === true, error: s.ok === true ? null : (s.error ?? null) } : null,
      problems: rows.rows.map((r) => ({ email: r.email, reason: r.reason, lastUpdateAt: r.last_update_at })),
    });
  } catch (err: any) {
    // 42P01 = la tabla aún no existe (el lambda la crea en su primer barrido).
    if (err?.code === '42P01') return NextResponse.json({ checked: false, lastSync: null, problems: [] });
    throw err;
  }
}
