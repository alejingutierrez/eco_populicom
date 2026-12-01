/**
 * INT-02 — carga de SOLO LECTURA de los correos programados y enviados con su
 * archivo de composición (`report_send_log.composition`), vía eco-migration.
 *
 * La usan la prueba retroactiva de titulares y la muestra para revisión
 * humana. Un día por consulta (la respuesta del lambda tiene tope de tamaño)
 * y, si un día no cabe, un correo por consulta. `--cache=<archivo>` guarda lo
 * leído para no repetir consultas al afinar reglas; ese archivo trae texto de
 * menciones reales y no se versiona.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { type AnnotatedSampleSet, type CodeDefect, type Draft, type Fact, type FactPackage, type QaDefect } from '@eco/shared';
import type { ReadOnlyClient } from './eco-migration-client.ts';
import { archivedFactPackage } from './int-02-enviados.ts';

export const TZ_OFFSET_H = 4; // Puerto Rico (AST, sin horario de verano)
export const addDays = (ymd: string, k: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
export const todayPr = () => new Date(Date.now() - TZ_OFFSET_H * 3_600_000).toISOString().slice(0, 10);
/** Día de Puerto Rico de un instante ISO. */
export const prDay = (iso: string) => new Date(Date.parse(iso) - TZ_OFFSET_H * 3_600_000).toISOString().slice(0, 10);
export const KIND: Record<string, 'Diario' | 'Semanal'> = { 'daily-sentiment-summary': 'Diario', 'weekly-comparison-v1': 'Semanal' };

export interface ArchivedSend {
  id: string;
  slug: string;
  agencyName: string;
  /** Siglas con las que el motor nombró a la agencia. */
  agencyShortName: string | null;
  templateKey: string;
  sentAt: string;
  subject: string | null;
  composerVersion: string | null;
  profile: string | null;
  window: { startYmd?: string; endYmd?: string; dayYmd?: string | null } | null;
  facts: Record<string, Fact>;
  samples: AnnotatedSampleSet | null;
  draft1Raw: Draft | null;
  draft1: Draft | null;
  draft2Raw: Draft | null;
  draft2: Draft | null;
  final: Draft | null;
  qaAgent: QaDefect[];
  qaCode: CodeDefect[];
  safetyNetLog: Array<{ action: string; where?: string; text?: string; after?: string; reasons?: CodeDefect[] }>;
  correctorRan: boolean;
  degraded: boolean;
}

const COLS = `l.id, a.slug, a.name AS agency_name, l.template_key, l.sent_at, l.subject,
       l.composition->>'composerVersion' AS composer_version,
       l.composition->>'profile' AS profile,
       l.composition->'agency'->>'shortName' AS short_name,
       l.composition->'window' AS win,
       l.composition->'facts' AS facts,
       l.composition->'samples' AS samples,
       l.composition->'draft1Raw' AS d1raw, l.composition->'draft1' AS d1,
       l.composition->'draft2Raw' AS d2raw, l.composition->'draft2' AS d2,
       l.composition->'final' AS final,
       l.composition->'qa'->'agent' AS qa_agent, l.composition->'qa'->'code' AS qa_code,
       l.composition->'safetyNetLog' AS net,
       l.composition->'correctorRan' AS corrector_ran,
       l.composition->'degraded' AS degraded`;
const FROM = `FROM report_send_log l JOIN agencies a ON a.id = l.agency_id
      WHERE l.trigger = 'scheduled' AND l.status = 'sent' AND l.composition IS NOT NULL
        AND l.template_key IN ('daily-sentiment-summary', 'weekly-comparison-v1')`;

const obj = <T>(v: unknown): T | null => (v && typeof v === 'object' ? (v as T) : null);
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

function toSend(x: any): ArchivedSend {
  return {
    id: String(x.id), slug: x.slug, agencyName: x.agency_name, agencyShortName: x.short_name ?? null, templateKey: x.template_key,
    sentAt: typeof x.sent_at === 'string' ? x.sent_at : new Date(x.sent_at).toISOString(),
    subject: x.subject ?? null, composerVersion: x.composer_version ?? null, profile: x.profile ?? null,
    window: obj(x.win), facts: obj<Record<string, Fact>>(x.facts) ?? {}, samples: obj<AnnotatedSampleSet>(x.samples),
    draft1Raw: obj<Draft>(x.d1raw), draft1: obj<Draft>(x.d1), draft2Raw: obj<Draft>(x.d2raw), draft2: obj<Draft>(x.d2),
    final: obj<Draft>(x.final), qaAgent: arr<QaDefect>(x.qa_agent), qaCode: arr<CodeDefect>(x.qa_code),
    safetyNetLog: arr(x.net), correctorRan: x.corrector_ran === true, degraded: x.degraded === true,
  };
}

async function loadDay(client: ReadOnlyClient, day: string): Promise<ArchivedSend[]> {
  const range = [`${day}T0${TZ_OFFSET_H}:00:00Z`, `${addDays(day, 1)}T0${TZ_OFFSET_H}:00:00Z`];
  const where = `${FROM} AND l.sent_at >= $1 AND l.sent_at < $2`;
  try {
    const r = await client.query<any>(`SELECT ${COLS} ${where} ORDER BY l.sent_at`, range);
    return r.rows.map(toSend);
  } catch {
    // El día no cupo en una respuesta: un correo por consulta.
    const ids = await client.query<{ id: string }>(`SELECT l.id ${where} ORDER BY l.sent_at`, range);
    const out: ArchivedSend[] = [];
    for (const { id } of ids.rows) {
      const r = await client.query<any>(`SELECT ${COLS} ${FROM} AND l.id = $1`, [id]);
      out.push(...r.rows.map(toSend));
    }
    return out;
  }
}

export interface LoadOptions {
  from: string;
  to: string;
  /** Archivo JSON local: si existe se lee de ahí; si no, se escribe tras cargar. */
  cache?: string;
  log?: (msg: string) => void;
}

export async function loadArchivedSends(client: ReadOnlyClient | (() => ReadOnlyClient), opts: LoadOptions): Promise<ArchivedSend[]> {
  if (opts.cache && existsSync(opts.cache)) {
    const c = JSON.parse(readFileSync(opts.cache, 'utf8')) as { from: string; to: string; sends: ArchivedSend[] };
    if (c.from === opts.from && c.to === opts.to) return c.sends;
    opts.log?.(`el caché es de ${c.from} a ${c.to}; se vuelve a leer`);
  }
  const cl = typeof client === 'function' ? client() : client;
  const sends: ArchivedSend[] = [];
  for (let d = opts.from; d <= opts.to; d = addDays(d, 1)) {
    const rows = await loadDay(cl, d);
    opts.log?.(`${d}: ${rows.length} correos`);
    sends.push(...rows);
  }
  if (opts.cache) writeFileSync(opts.cache, JSON.stringify({ from: opts.from, to: opts.to, sends }));
  return sends;
}

/** `day` para el Diario, `period` para el Semanal: el alcance con que el motor lo compuso. */
export const scopeOf = (s: ArchivedSend): 'day' | 'period' => (s.templateKey === 'daily-sentiment-summary' ? 'day' : 'period');

/** Paquete de hechos tal como lo vio el motor (ver `archivedFactPackage`). */
export const factPackageOf = (s: ArchivedSend): FactPackage => archivedFactPackage(s.facts, s.window, prDay(s.sentAt));
