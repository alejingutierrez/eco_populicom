// Registro de uso por llamada (AI-01, P1): tarea, modelo, tokens y costo.
// Es lo que permite decir qué tarea gasta cuánto y si la caché ahorra.

import { priceOf } from './models';

export interface LlmUsage {
  /** Tokens de entrada cobrados a precio completo. */
  inputNew: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** Tokens de entrada leídos de caché (a ~10 % o menos del precio). */
  cacheRead: number;
  output: number;
}

export const ZERO_USAGE: LlmUsage = { inputNew: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };

/** `usage` tal como lo devuelve la API de Messages. */
export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}

export function toUsage(raw: RawUsage | undefined | null): LlmUsage {
  const w5 = raw?.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  const w1 = raw?.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const writeTotal = raw?.cache_creation_input_tokens ?? 0;
  return {
    inputNew: raw?.input_tokens ?? 0,
    // Sin desglose, el total de escritura se cuenta a 5 min (el TTL por defecto de la API).
    cacheWrite5m: w5 + w1 === 0 ? writeTotal : w5,
    cacheWrite1h: w1,
    cacheRead: raw?.cache_read_input_tokens ?? 0,
    output: raw?.output_tokens ?? 0,
  };
}

export function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    inputNew: a.inputNew + b.inputNew,
    cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
    cacheRead: a.cacheRead + b.cacheRead,
    output: a.output + b.output,
  };
}

/** Costo en USD, o `null` si el modelo no tiene precio en la tabla. */
export function costOf(model: string, u: LlmUsage): number | null {
  const p = priceOf(model);
  if (!p) return null;
  const M = 1_000_000;
  return (
    (u.inputNew * p.input + u.cacheWrite5m * p.cacheWrite5m + u.cacheWrite1h * p.cacheWrite1h + u.cacheRead * p.cacheRead + u.output * p.output) / M
  );
}

/** Parte de la entrada que salió de caché (0 a 1). Es la cifra del criterio «la caché reduce el costo, medido». */
export function cacheReadShare(u: LlmUsage): number {
  const total = u.inputNew + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead;
  return total === 0 ? 0 : u.cacheRead / total;
}

export interface LlmUsageRecord {
  /** Nombre de la tarea: `processor.classify`, `composer.writer`, `web.chat`… */
  task: string;
  /** Modelo que respondió (no el que se pidió, si hubo respaldo). */
  model: string;
  /** Modelo pedido primero, cuando respondió otro. */
  fallbackFrom?: string;
  stopReason: string;
  usage: LlmUsage;
  costUsd: number | null;
  ms: number;
  ok: boolean;
  error?: string;
}

export type LlmUsageSink = (record: LlmUsageRecord) => void;

/**
 * Sumidero por defecto: una línea JSON por llamada en stdout. En Lambda y en
 * ECS termina en CloudWatch Logs; se consulta con Logs Insights
 * (`filter ispresent(llm_usage.task) | stats sum(llm_usage.costUsd) by llm_usage.task`).
 */
export const logUsage: LlmUsageSink = (record) => {
  console.log(JSON.stringify({ llm_usage: record }));
};

export class LlmBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmBudgetError';
  }
}

/**
 * Acumula el uso de varias llamadas de una misma corrida. Con `maxCostUsd`,
 * `add` lanza cuando el costo conocido lo supera (freno para flujos de varios pasos).
 */
export class UsageLedger {
  private totals: LlmUsage = { ...ZERO_USAGE };
  private costUsd = 0;
  private costKnown = true;
  readonly calls: LlmUsageRecord[] = [];

  constructor(private readonly maxCostUsd?: number) {}

  add(record: LlmUsageRecord): void {
    this.totals = addUsage(this.totals, record.usage);
    this.calls.push(record);
    if (record.costUsd === null) this.costKnown = false;
    else this.costUsd += record.costUsd;
    if (this.maxCostUsd !== undefined && this.maxCostUsd > 0 && this.costUsd > this.maxCostUsd) {
      throw new LlmBudgetError(`costo ${this.costUsd.toFixed(4)} USD por encima del tope (${this.maxCostUsd.toFixed(4)})`);
    }
  }

  snapshot(): { usage: LlmUsage; costUsd: number | null; calls: number; cacheReadShare: number } {
    return {
      usage: { ...this.totals },
      costUsd: this.costKnown ? +this.costUsd.toFixed(6) : null,
      calls: this.calls.length,
      cacheReadShare: cacheReadShare(this.totals),
    };
  }
}
