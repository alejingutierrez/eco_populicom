/**
 * COR-07: destinatarios por tipo de correo.
 *
 * `report_configs.recipients` es la lista del Diario. `weekly_recipients` es
 * la lista propia del Semanal: NULL = el Semanal va a las mismas personas que
 * el Diario; un arreglo (aunque esté vacío) = lista propia, y vacío significa
 * «no enviar el Semanal».
 */
export type RecipientReportType = 'daily' | 'weekly';

export interface RecipientLists {
  recipients?: unknown;
  weekly_recipients?: unknown;
}

function cleanList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const e = x.trim();
    const k = e.toLowerCase();
    if (!e || seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
}

/** Lista a la que va un tipo de correo. Nunca devuelve null. */
export function recipientsFor(cfg: RecipientLists, type: RecipientReportType): string[] {
  if (type === 'weekly' && Array.isArray(cfg.weekly_recipients)) return cleanList(cfg.weekly_recipients);
  return cleanList(cfg.recipients);
}
