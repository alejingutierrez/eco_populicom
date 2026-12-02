// Capa LLM del asesor (spec §5.1–§5.2). Backend `runtime`: bedrock-runtime con los
// perfiles us.*. El cliente se inyecta (`send`) como en bedrock.ts; el comando del
// SDK se importa en dinámico para no empaquetarlo en apps/web.

import { createLlm, type Llm, type LlmRequest, type LlmResponse } from '../llm/client';
import { ADVISOR_PRICING, type AdvisorEffort } from './models';

// ---- Tipos de mensaje --------------------------------------------------------

export interface CacheControl {
  type: 'ephemeral';
  ttl?: '5m' | '1h';
}

export type AdvisorContentBlock =
  | { type: 'text'; text: string; cache_control?: CacheControl }
  // Thinking se devuelve tal cual en el historial (spec §5.2 regla 5); nunca se muestra.
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; cache_control?: CacheControl };

export interface AdvisorMessage {
  /** `system` a mitad de conversación (spec §5.2 regla 5): aviso del harness, nunca dentro de un tool_result. */
  role: 'user' | 'assistant' | 'system';
  content: string | AdvisorContentBlock[];
}

export interface AdvisorTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Herramientas estrictas (spec §5.2 regla 2). */
  strict: true;
}

export interface AdvisorRequest {
  model: string;
  effort: AdvisorEffort;
  maxTokens: number;
  system?: AdvisorContentBlock[];
  messages: AdvisorMessage[];
  tools?: AdvisorTool[];
  /** Salida estructurada (spec §5.2 regla 2): JSON Schema validado por el servicio. */
  outputSchema?: Record<string, unknown>;
}

export interface AdvisorUsage {
  inputNew: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

export interface AdvisorResponse {
  model: string;
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'stop_sequence' | 'pause_turn' | string;
  content: AdvisorContentBlock[];
  usage: AdvisorUsage;
  ms: number;
}

export interface AdvisorStreamHandlers {
  onTextDelta?: (text: string) => void;
}

export interface AdvisorLLM {
  create(req: AdvisorRequest): Promise<AdvisorResponse>;
  stream(req: AdvisorRequest, handlers?: AdvisorStreamHandlers): Promise<AdvisorResponse>;
}

// ---- Reglas de request (spec §5.2) -------------------------------------------

const FORBIDDEN_SAMPLING = ['temperature', 'top_p', 'top_k'] as const;

/**
 * Cuerpo de la API de Messages, ya armado. Lanza si viola las reglas del módulo:
 * sampling explícito o `tool_choice` forzado. Se usa en todo envío.
 */
export function assertAdvisorRequestRules(body: Record<string, unknown>): void {
  for (const k of FORBIDDEN_SAMPLING) {
    if (k in body) throw new Error(`advisor: request con "${k}" prohibido (spec §5.2)`);
  }
  const tc = body.tool_choice as { type?: string } | undefined;
  if (tc && (tc.type === 'any' || tc.type === 'tool')) {
    throw new Error(`advisor: tool_choice forzado "${tc.type}" prohibido (spec §5.2)`);
  }
}

/** Cuerpo de bedrock-runtime (formato Anthropic Messages). Sin temperature ni tool_choice. */
export function buildRuntimeBody(req: AdvisorRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: req.maxTokens,
    output_config: { effort: req.effort },
    // Resumen, no `updates`: el beta de updates no entrega texto (investigacion/13, V4).
    thinking: { type: 'adaptive', display: 'summarized' },
    messages: req.messages,
  };
  if (req.system?.length) body.system = req.system;
  if (req.tools?.length) body.tools = req.tools;
  if (req.outputSchema) {
    body.output_config = { effort: req.effort, format: { type: 'json_schema', schema: req.outputSchema } };
  }
  assertAdvisorRequestRules(body);
  return body;
}

// ---- Libro de tokens (spec §5.2 regla 7) -------------------------------------

export class AdvisorBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdvisorBudgetError';
  }
}

export class TokenLedger {
  private totals: AdvisorUsage = { inputNew: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
  private costUsd = 0;
  private costKnown = true;
  readonly calls: Array<{ model: string; stopReason: string; usage: AdvisorUsage; ms: number }> = [];

  constructor(private readonly expectedCostUsd: number, private readonly abortFactor = 3) {}

  add(model: string, res: AdvisorResponse): void {
    const u = res.usage;
    this.totals = {
      inputNew: this.totals.inputNew + u.inputNew,
      cacheWrite5m: this.totals.cacheWrite5m + u.cacheWrite5m,
      cacheWrite1h: this.totals.cacheWrite1h + u.cacheWrite1h,
      cacheRead: this.totals.cacheRead + u.cacheRead,
      output: this.totals.output + u.output,
    };
    this.calls.push({ model: res.model, stopReason: res.stopReason, usage: u, ms: res.ms });
    const cost = costOf(model, u);
    if (cost === null) this.costKnown = false;
    else this.costUsd += cost;
    if (this.expectedCostUsd > 0 && this.costUsd > this.expectedCostUsd * this.abortFactor) {
      throw new AdvisorBudgetError(
        `error_budget: costo ${this.costUsd.toFixed(4)} USD > ${this.abortFactor}× el esperado (${this.expectedCostUsd.toFixed(4)})`,
      );
    }
  }

  snapshot(): { usage: AdvisorUsage; costUsd: number | null } {
    return { usage: { ...this.totals }, costUsd: this.costKnown ? +this.costUsd.toFixed(6) : null };
  }
}

/** Costo de una llamada en USD, o null si el modelo no tiene precio verificado en la tabla. */
export function costOf(model: string, u: AdvisorUsage): number | null {
  const p = ADVISOR_PRICING.models[model];
  if (!p) return null;
  const M = 1_000_000;
  return (
    (u.inputNew * p.input) / M +
    (u.cacheWrite5m * p.cacheWrite5m) / M +
    (u.cacheWrite1h * p.cacheWrite1h) / M +
    (u.cacheRead * p.cacheRead) / M +
    (u.output * p.output) / M
  );
}

// ---- Implementación runtime --------------------------------------------------

/** Cliente estructural: el caller pasa su BedrockRuntimeClient. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BedrockClientLike = { send: (cmd: any) => Promise<any> };

/** Request del asesor → request de la conexión única. Sin temperature ni herramienta forzada (spec §5.2). */
function toLlmRequest(req: AdvisorRequest): LlmRequest {
  return {
    task: 'advisor',
    model: req.model,
    maxTokens: req.maxTokens,
    effort: req.effort,
    thinking: 'summarized',
    system: req.system,
    messages: req.messages,
    tools: req.tools,
    outputSchema: req.outputSchema,
  };
}

function toAdvisorResponse(res: LlmResponse): AdvisorResponse {
  return { model: res.model, stopReason: res.stopReason, content: res.content, usage: res.usage, ms: res.ms };
}

/** Adaptador delgado sobre la conexión única (`../llm`): el transporte y el registro de uso viven allí. */
export class RuntimeLLM implements AdvisorLLM {
  private readonly llm: Llm;

  constructor(client: BedrockClientLike) {
    this.llm = createLlm(client);
  }

  async create(req: AdvisorRequest): Promise<AdvisorResponse> {
    return toAdvisorResponse(await this.llm.create(toLlmRequest(req)));
  }

  async stream(req: AdvisorRequest, handlers: AdvisorStreamHandlers = {}): Promise<AdvisorResponse> {
    return toAdvisorResponse(await this.llm.stream(toLlmRequest(req), handlers.onTextDelta));
  }
}

// ---- Salida estructurada -------------------------------------------------------

export class AdvisorStructuredError extends Error {
  constructor(message: string, readonly stopReason: string) {
    super(message);
    this.name = 'AdvisorStructuredError';
  }
}

/**
 * JSON de una respuesta con `outputSchema`. Lanza si la respuesta no fue `end_turn`
 * (refusal o max_tokens, spec §5.2 regla 4) o si el texto no es JSON. El caller valida
 * el contenido contra su esquema con los validadores de schemas.ts.
 */
export function structuredJson(res: AdvisorResponse): unknown {
  if (res.stopReason !== 'end_turn') {
    throw new AdvisorStructuredError(`salida estructurada interrumpida: ${res.stopReason}`, res.stopReason);
  }
  const text = res.content
    .filter((b): b is Extract<AdvisorContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
  try {
    return JSON.parse(text);
  } catch {
    throw new AdvisorStructuredError('la salida estructurada no es JSON válido', res.stopReason);
  }
}
