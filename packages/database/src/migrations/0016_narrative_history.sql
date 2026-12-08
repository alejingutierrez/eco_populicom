-- C4 (dic-2026): historial de estados y linaje de narrativas.
-- La aplica el propio lambda eco-narrative-cluster al arrancar
-- (ensureHistorySchema); este archivo es la referencia del esquema.

CREATE TABLE IF NOT EXISTS narrative_status_events (
  id           bigserial PRIMARY KEY,
  narrative_id uuid NOT NULL REFERENCES narratives(id) ON DELETE CASCADE,
  agency_id    uuid NOT NULL,
  from_status  varchar(16),
  to_status    varchar(16) NOT NULL,
  changed_at   timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_narrative_status_events_narrative
  ON narrative_status_events (narrative_id, changed_at);
CREATE INDEX IF NOT EXISTS idx_narrative_status_events_agency
  ON narrative_status_events (agency_id, changed_at);

ALTER TABLE narratives ADD COLUMN IF NOT EXISTS revives_narrative_id uuid;
-- La columna no está en el esquema de Drizzle a propósito: la web se despliega
-- al mergear y el lambda después; añadirla antes de que exista rompería
-- cualquier lectura de la tabla entera. Se añade cuando el lambda esté desplegado.
