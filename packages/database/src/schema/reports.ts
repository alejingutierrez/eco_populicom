import { pgTable, uuid, varchar, text, boolean, integer, timestamp, jsonb, index, date, primaryKey } from 'drizzle-orm/pg-core';
import { agencies } from './agencies';
import { users } from './users';

/** Valores de `report_configs.composer_mode` (plan, sección 1, principio 2). */
export type ComposerMode = 'legacy' | 'shadow' | 'agentic';

/**
 * report_configs — configuración por agencia del envío automático de los
 * reportes por correo (diario y semanal). Una fila por agencia. La Lambda
 * eco-weekly-report corre cada hora (EventBridge), itera las configs activas,
 * y envía el DIARIO cuando la hora local (según `timezone`) coincide con
 * `sendHourLocal`; el SEMANAL además exige que el día local coincida con
 * `weeklySendDow` (default viernes) y `weeklyEnabled`.
 */
export const reportConfigs = pgTable(
  'report_configs',
  {
    agencyId: uuid('agency_id').primaryKey().references(() => agencies.id, { onDelete: 'cascade' }),
    isActive: boolean('is_active').notNull().default(true),
    /** Hora local (0–23) en la que se dispara el envío. Minuto siempre = 0. */
    sendHourLocal: integer('send_hour_local').notNull().default(6),
    /** IANA timezone, default America/Puerto_Rico (AST, UTC-4 sin DST). */
    timezone: varchar('timezone', { length: 64 }).notNull().default('America/Puerto_Rico'),
    /** Clave del template del reporte diario ("daily-sentiment-summary";
     *  antes se llamaba "weekly-sentiment-summary" — self-heal lo migró). */
    templateKey: varchar('template_key', { length: 64 }).notNull().default('daily-sentiment-summary'),
    /** Envío del resumen semanal comparativo (viernes por default). */
    weeklyEnabled: boolean('weekly_enabled').notNull().default(true),
    /** Día local de envío del semanal — convención JS getDay (0=dom … 6=sáb). */
    weeklySendDow: integer('weekly_send_dow').notNull().default(5),
    /** Hora local (0–23) del semanal, independiente del diario. Default 15 = 3 PM. */
    weeklySendHourLocal: integer('weekly_send_hour_local').notNull().default(15),
    /**
     * Interpretación v1 (0013): motor de redacción de los correos por agencia.
     * `legacy` = textos actuales; `shadow` = el motor corre y archiva sin
     * enviar su salida; `agentic` = el motor redacta el correo enviado.
     * Default `legacy`: sin cambio de comportamiento.
     */
    composerMode: varchar('composer_mode', { length: 10 }).notNull().$type<ComposerMode>().default('legacy'),
    /** Lista del Diario (y del Semanal mientras `weeklyRecipients` sea NULL). */
    recipients: jsonb('recipients').notNull().$type<string[]>().default([]),
    /** COR-07 (0017): lista propia del Semanal. NULL = usa `recipients`; [] = no enviar el Semanal. */
    weeklyRecipients: jsonb('weekly_recipients').$type<string[] | null>(),
    fromEmail: varchar('from_email', { length: 255 }).notNull().default('agutierrez@populicom.com'),
    fromName: varchar('from_name', { length: 255 }).notNull().default('Populicom Radar'),
    updatedBy: uuid('updated_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_report_configs_active').on(t.isActive)],
);

/**
 * report_send_log — histórico de envíos (éxitos y fallos) del reporte
 * automático. Alimenta la tabla del dashboard admin.
 */
export const reportSendLog = pgTable(
  'report_send_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agencyId: uuid('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    recipients: jsonb('recipients').notNull().$type<string[]>(),
    fromEmail: varchar('from_email', { length: 255 }).notNull(),
    templateKey: varchar('template_key', { length: 64 }).notNull(),
    /** "scheduled" (EventBridge) · "manual" (UI admin) · "test" (dryRun) */
    trigger: varchar('trigger', { length: 32 }).notNull(),
    /** "sent" · "skipped" (fuera de hora) · "failed" · "no_recipients" · "no_data" */
    status: varchar('status', { length: 32 }).notNull(),
    messageId: varchar('message_id', { length: 255 }),
    error: text('error'),
    /** Totales del reporte enviado (útil para la lista histórica). */
    stats: jsonb('stats').$type<{ negative: number; neutral: number; positive: number; total: number }>(),
    triggeredBy: uuid('triggered_by').references(() => users.id),
    // Interpretación v1 (0013; spec 5.2): archivo de cada envío. NULL en los
    // envíos del motor legacy y en los anteriores a la migración.
    /** Asunto enviado, en texto plano. */
    subject: text('subject'),
    /** Titular del correo, en texto plano. */
    headline: text('headline'),
    /** Composición completa: hechos, hallazgos, borradores, defectos, texto final, modelos y tiempos. */
    composition: jsonb('composition').$type<Record<string, unknown>>(),
    /** Versión del motor de redacción que produjo `composition`. */
    composerVersion: varchar('composer_version', { length: 24 }),
  },
  (t) => [
    index('idx_report_send_log_agency_id').on(t.agencyId),
    index('idx_report_send_log_sent_at').on(t.sentAt),
  ],
);

/** Tipo de correo de `report_compositions.report_type`. */
export type ReportCompositionType = 'daily' | 'weekly';
/** `complete`: el redactor produjo texto; `degraded`: texto determinista (no se envía). */
export type ReportCompositionStatus = 'complete' | 'degraded';

/**
 * report_compositions (0014; interpretación v1, WP-6) — composición del motor
 * de redacción por agencia, tipo de correo y fin de periodo. La deja la
 * composición anticipada (acción `compose` de eco-weekly-report, 2 h antes del
 * envío) y la lee el envío de la hora configurada. Una fila por periodo: un
 * reintento la reemplaza, salvo que una `degraded` intente pisar una
 * `complete`.
 */
export const reportCompositions = pgTable(
  'report_compositions',
  {
    agencyId: uuid('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
    /** 'daily' | 'weekly'. */
    reportType: varchar('report_type', { length: 10 }).notNull().$type<ReportCompositionType>(),
    /** Último día (calendario PR) de la ventana del correo. */
    periodEnd: date('period_end').notNull(),
    composerVersion: varchar('composer_version', { length: 24 }).notNull(),
    /** Composición completa del motor (hechos, muestras, borradores, QA, texto final, modelos, tiempos). */
    composition: jsonb('composition').notNull().$type<Record<string, unknown>>(),
    status: varchar('status', { length: 16 }).notNull().$type<ReportCompositionStatus>(),
    /** Momento de la última composición guardada para el periodo. */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'report_compositions_pk', columns: [t.agencyId, t.reportType, t.periodEnd] })],
);
