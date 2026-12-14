-- COR-07 (dic-2026): lista propia de destinatarios del Semanal.
-- La aplica el propio lambda eco-weekly-report al arrancar
-- (ensureReportsSchema); este archivo es la referencia del esquema.
--
-- NULL  = el Semanal va a la lista del Diario (report_configs.recipients).
-- []    = lista propia vacía: el Semanal no se envía.
-- [...] = lista propia del Semanal.

ALTER TABLE report_configs ADD COLUMN IF NOT EXISTS weekly_recipients JSONB;
