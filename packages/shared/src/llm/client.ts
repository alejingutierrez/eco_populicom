// La conexión única con Claude en Bedrock (AI-01, P1).
//
// Toda llamada del proyecto pasa por aquí: arma el cuerpo que cada modelo
// acepta (ver `models.ts`), normaliza la respuesta y deja registro de tarea,
// modelo, tokens y costo (ver `usage.ts`).
//
// Backend: `bedrock-runtime` con InvokeModel, formato Messages de Anthropic.
// El cliente se inyecta (`send`) y los comandos del SDK se importan en
// dinámico para no empaquetar `@aws-sdk/client-bedrock-runtime` en apps/web.
// Este módulo NO se re-exporta por el barrel de `@eco/shared`: se importa por
// ruta (`@eco/shared/src/llm`).

import { capsOf, type LlmEffort } from './models';
import { costOf, logUsage, toUsage, ZERO_USAGE, type LlmUsage, type LlmUsageRecord, type LlmUsageSink, type RawUsage } from './usage';

// ---- Tipos ---------------------------------------------------------------------

export interface CacheControl {
  type: 'ephemeral';
  ttl?: '5m' | '1h';
}

export type LlmContentBlock =
  | { type: 'text'; text: string; cache_control?: CacheControl }
  // El razonamiento se devuelve tal cual en el historial; nunca se muestra.
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean; cache_control?: CacheControl };

export interface LlmMessage {
  /** `system` a mitad de conversación: aviso del operador (solo modelos 5.x). */
  role: 'user' | 'assistant' | 'system';
  content: string | LlmContentBlock[];
}

export interface LlmTool {
  name: string;
  description?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input_schema: Record<string, any>;
  /** Herramienta estricta: el servicio valida los argumentos contra el esquema. */
  strict?: boolean;
  cache_control?: CacheControl;
}

export interface LlmRequest {
  /** Nombre de la tarea para el registro de uso: `processor.classify`, `web.chat`… */
  task: string;
  model: string;
  /** Modelos de respaldo, en orden. Se prueban si el anterior falla. Por defecto, ninguno. */
  fallbackModels?: string[];
  maxTokens: number;
  system?: string | LlmContentBlock[];
  messages: LlmMessage[];
  tools?: LlmTool[];
  /**
   * Obliga a responder con esta herramienta. En los modelos que rechazan
   * `tool_choice` forzado va `auto` y la instrucción se añade al último mensaje.
   */
  forceTool?: string;
  /** Salida estructurada: JSON Schema que valida el servicio (`output_config.format`). */
  outputSchema?: Record<string, unknown>;
  /** Profundidad de razonamiento. Sin valor, el modelo usa su nivel por defecto. */
  effort?: LlmEffort;
  /** Solo se envía a los modelos que la aceptan (4.6 y anteriores). */
  temperature?: number;
  /** `summarized` pide el resumen del razonamiento. Sin valor, no se envía `thinking`. */
  thinking?: 'summarized';
}

export interface LlmResponse {
  task: string;
  /** Modelo que respondió. */
  model: string;
  stopReason: string;
  content: LlmContentBlock[];
  usage: LlmUsage;
  costUsd: number | null;
  ms: number;
}

export type LlmStreamEvent = { type: 'text'; text: string };

/** Cliente estructural: quien llama pasa su `BedrockRuntimeClient`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BedrockClientLike = { send: (cmd: any) => Promise<any> };

export interface LlmOptions {
  /** Dónde va el registro de uso. Por defecto, una línea JSON en stdout. `null` lo apaga. */
  onUsage?: LlmUsageSink | null;
  warn?: (msg: string) => void;
}

// ---- Errores -------------------------------------------------------------------

/** La respuesta se cortó o fue rechazada (`max_tokens`, `refusal`…). */
export class LlmStopError extends Error {
  constructor(readonly model: string, readonly stopReason: string) {
    // El texto conserva «stopped with reason=… (likely truncated)»: el motor de
    // correos lo busca para reintentar con más tokens.
    super(`Model ${model} stopped with reason="${stopReason}"${stopReason === 'max_tokens' ? ' (likely truncated)' : ''}`);
    this.name = 'LlmStopError';
  }
}

/** Se pidió una herramienta y el modelo contestó sin llamarla. */
export class LlmNoToolUseError extends Error {
  constructor(readonly model: string, readonly tool: string, readonly stopReason: string) {
    super(`Model ${model} did not return tool_use block for "${tool}" (stop_reason=${stopReason})`);
    this.name = 'LlmNoToolUseError';
  }
}

/** El modelo no admite lo que se pidió y no hay equivalente. */
export class LlmCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmCapabilityError';
  }
}

// ---- Cuerpo del request ----------------------------------------------------------

export function forceToolInstruction(toolName: string): string {
  return `Entrega tu respuesta ÚNICAMENTE llamando a la herramienta \`${toolName}\`. No escribas texto fuera de esa llamada.`;
}

/** Añade la instrucción al último mensaje (que debe ser del usuario). */
function withForceToolInstruction(messages: LlmMessage[], toolName: string): LlmMessage[] {
  const idx = messages.length - 1;
  const last = messages[idx];
  if (!last || last.role !== 'user') {
    throw new LlmCapabilityError('forceTool en un modelo sin tool_choice forzado necesita que el último mensaje sea del usuario');
  }
  const instruction = forceToolInstruction(toolName);
  const content: string | LlmContentBlock[] =
    typeof last.content === 'string'
      ? `${last.content}\n\n${instruction}`
      : [...last.content, { type: 'text', text: instruction }];
  return [...messages.slice(0, idx), { ...last, content }];
}

/**
 * Cuerpo de InvokeModel para `model`. Función pura: es lo que cubren las
 * pruebas, modelo por modelo.
 */
export function buildBody(req: LlmRequest, model: string = req.model): Record<string, unknown> {
  const caps = capsOf(model);
  const body: Record<string, unknown> = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: req.maxTokens,
  };

  if (typeof req.system === 'string' ? req.system.length > 0 : !!req.system?.length) body.system = req.system;

  let messages = req.messages;

  if (req.tools?.length) {
    body.tools = req.tools.map((t) => {
      const tool: Record<string, unknown> = { name: t.name, ...(t.description !== undefined ? { description: t.description } : {}), input_schema: t.input_schema };
      if (t.strict && caps.structuredOutput) tool.strict = true;
      if (t.cache_control) tool.cache_control = t.cache_control;
      return tool;
    });
  }

  if (req.forceTool) {
    if (!req.tools?.some((t) => t.name === req.forceTool)) {
      throw new LlmCapabilityError(`forceTool "${req.forceTool}" no está en tools`);
    }
    if (caps.forcedToolChoice) {
      body.tool_choice = { type: 'tool', name: req.forceTool };
    } else {
      body.tool_choice = { type: 'auto' };
      messages = withForceToolInstruction(messages, req.forceTool);
    }
  }
  body.messages = messages;

  if (req.temperature !== undefined && caps.sampling) body.temperature = req.temperature;

  const outputConfig: Record<string, unknown> = {};
  if (req.effort && caps.effort) {
    // `xhigh` llegó con Opus 4.7: en los 4.6 se baja a `high`.
    outputConfig.effort = req.effort === 'xhigh' && caps.sampling ? 'high' : req.effort;
  }
  if (req.outputSchema) {
    if (!caps.structuredOutput) {
      throw new LlmCapabilityError(`${model} no admite salida estructurada; usa una herramienta con forceTool`);
    }
    outputConfig.format = { type: 'json_schema', schema: req.outputSchema };
  }
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;

  if (req.thinking === 'summarized' && caps.adaptiveThinking) {
    body.thinking = { type: 'adaptive', display: 'summarized' };
  }

  return body;
}

// ---- Lectura de respuestas -------------------------------------------------------

const decoder = /* @__PURE__ */ new TextDecoder();

function decodeJson(bytes: Uint8Array | string): Record<string, unknown> {
  return JSON.parse(typeof bytes === 'string' ? bytes : decoder.decode(bytes));
}

/** Texto visible de la respuesta (une los bloques `text`; ignora el razonamiento). */
export function textOf(res: Pick<LlmResponse, 'content'>): string {
  return res.content
    .filter((b): b is Extract<LlmContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/** Argumentos de la llamada a `toolName`, o `undefined` si el modelo no la llamó. */
export function toolInputOf(res: Pick<LlmResponse, 'content'>, toolName: string): unknown {
  const block = res.content.find(
    (b): b is Extract<LlmContentBlock, { type: 'tool_use' }> => b.type === 'tool_use' && b.name === toolName,
  );
  return block?.input;
}

/** JSON de una respuesta pedida con `outputSchema`. Lanza si se cortó o no es JSON. */
export function jsonOf(res: LlmResponse): unknown {
  if (res.stopReason !== 'end_turn') throw new LlmStopError(res.model, res.stopReason);
  return JSON.parse(textOf(res));
}

// ---- Cliente ---------------------------------------------------------------------

export interface StructuredRequest<T> extends Omit<LlmRequest, 'tools' | 'forceTool' | 'outputSchema'> {
  /** La respuesta llega como argumentos de esta herramienta. */
  tool: LlmTool;
  /** Validación del resultado; si lanza, se prueba el siguiente modelo de respaldo. */
  validate?: (input: unknown) => T;
}

export interface Llm {
  /** Una llamada. Devuelve la respuesta completa; no interpreta `stopReason`. */
  create(req: LlmRequest): Promise<LlmResponse>;
  /** Como `create`, entregando el texto a medida que llega. */
  stream(req: LlmRequest, onText?: (text: string) => void): Promise<LlmResponse>;
  /** Como `stream`, en forma de generador: cede el texto y retorna la respuesta completa. */
  streamEvents(req: LlmRequest): AsyncGenerator<LlmStreamEvent, LlmResponse, void>;
  /** Respuesta estructurada vía herramienta. Lanza si se cortó, fue rechazada o no llamó la herramienta. */
  structured<T = unknown>(req: StructuredRequest<T>): Promise<{ value: T; response: LlmResponse }>;
}

export function createLlm(client: BedrockClientLike, opts: LlmOptions = {}): Llm {
  const sink: LlmUsageSink | null = opts.onUsage === undefined ? logUsage : opts.onUsage;
  const warn = opts.warn ?? ((msg: string) => console.warn(msg));

  const record = (r: LlmUsageRecord) => {
    // El registro nunca tumba la llamada, salvo un tope de costo (UsageLedger), que sí debe propagarse.
    try {
      sink?.(r);
    } catch (err) {
      if ((err as Error)?.name === 'LlmBudgetError') throw err;
    }
  };

  const modelsOf = (req: Pick<LlmRequest, 'model' | 'fallbackModels'>): string[] => {
    const seen = new Set<string>();
    return [req.model, ...(req.fallbackModels ?? [])].filter((m) => !!m && !seen.has(m) && (seen.add(m), true));
  };

  /** Prueba `fn` con cada modelo en orden; registra los fallos y lanza el último. */
  async function withFallback<T>(req: LlmRequest, fn: (model: string) => Promise<{ out: T; res: LlmResponse }>): Promise<T> {
    const models = modelsOf(req);
    let lastErr: unknown = null;
    for (const model of models) {
      const t0 = Date.now();
      try {
        const { out, res } = await fn(model);
        record({
          task: req.task, model: res.model, stopReason: res.stopReason, usage: res.usage, costUsd: res.costUsd, ms: res.ms, ok: true,
          ...(model !== req.model ? { fallbackFrom: req.model } : {}),
        });
        return out;
      } catch (err) {
        if ((err as Error)?.name === 'LlmBudgetError' || err instanceof LlmCapabilityError) throw err;
        lastErr = err;
        const partial = (err as { response?: LlmResponse })?.response;
        const message = (err as Error)?.message ?? String(err);
        record({
          task: req.task, model, stopReason: partial?.stopReason ?? 'error', usage: partial?.usage ?? { ...ZERO_USAGE },
          costUsd: partial?.costUsd ?? null, ms: Date.now() - t0, ok: false, error: message.slice(0, 300),
          ...(model !== req.model ? { fallbackFrom: req.model } : {}),
        });
        warn(`[llm] ${req.task}: modelo ${model} falló: ${message}`);
      }
    }
    throw lastErr ?? new Error(`[llm] ${req.task}: ningún modelo respondió`);
  }

  async function invoke(req: LlmRequest, model: string): Promise<LlmResponse> {
    const { InvokeModelCommand } = await import('@aws-sdk/client-bedrock-runtime');
    const t0 = Date.now();
    const out = await client.send(
      new InvokeModelCommand({
        modelId: model,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify(buildBody(req, model)),
      }),
    );
    const r = decodeJson(out.body) as {
      model?: string; stop_reason?: string; content?: LlmContentBlock[]; usage?: RawUsage;
    };
    const usage = toUsage(r.usage);
    return {
      task: req.task,
      // Bedrock devuelve el ID interno del modelo; se conserva el perfil pedido, que es el que se factura.
      model,
      stopReason: r.stop_reason ?? 'end_turn',
      content: r.content ?? [],
      usage,
      costUsd: costOf(model, usage),
      ms: Date.now() - t0,
    };
  }

  async function* invokeStream(req: LlmRequest, model: string): AsyncGenerator<LlmStreamEvent, LlmResponse, void> {
    const { InvokeModelWithResponseStreamCommand } = await import('@aws-sdk/client-bedrock-runtime');
    const t0 = Date.now();
    const out = await client.send(
      new InvokeModelWithResponseStreamCommand({
        modelId: model,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify(buildBody(req, model)),
      }),
    );

    const blocks: Array<{ type: string; text?: string; id?: string; name?: string; json?: string; signature?: string }> = [];
    let rawUsage: RawUsage = {};
    let stopReason = 'end_turn';

    try {
    for await (const chunk of out.body ?? []) {
      const bytes: Uint8Array | undefined = chunk?.chunk?.bytes;
      if (!bytes) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ev = decodeJson(bytes) as any;
      switch (ev.type) {
        case 'message_start':
          rawUsage = { ...rawUsage, ...(ev.message?.usage ?? {}) };
          break;
        case 'content_block_start': {
          const cb = ev.content_block ?? {};
          blocks[ev.index] = { type: cb.type, text: cb.text ?? cb.thinking ?? '', id: cb.id, name: cb.name, json: '', signature: cb.signature ?? '' };
          break;
        }
        case 'content_block_delta': {
          const b = blocks[ev.index];
          if (!b) break;
          if (ev.delta?.type === 'text_delta') {
            b.text = (b.text ?? '') + ev.delta.text;
            if (ev.delta.text) yield { type: 'text', text: ev.delta.text };
          } else if (ev.delta?.type === 'input_json_delta') {
            b.json = (b.json ?? '') + ev.delta.partial_json;
          } else if (ev.delta?.type === 'thinking_delta') {
            b.text = (b.text ?? '') + ev.delta.thinking;
          } else if (ev.delta?.type === 'signature_delta') {
            b.signature = (b.signature ?? '') + ev.delta.signature;
          }
          break;
        }
        case 'message_delta':
          stopReason = ev.delta?.stop_reason ?? stopReason;
          rawUsage = { ...rawUsage, ...(ev.usage ?? {}) };
          break;
        default:
          break;
      }
    }
    } catch (err) {
      // Corte a mitad del stream: el error lleva los tokens ya contados.
      if (err && typeof err === 'object') Object.assign(err, { usage: toUsage(rawUsage) });
      throw err;
    }

    const content: LlmContentBlock[] = blocks.filter(Boolean).map((b): LlmContentBlock => {
      if (b.type === 'tool_use') return { type: 'tool_use', id: b.id ?? '', name: b.name ?? '', input: b.json ? JSON.parse(b.json) : {} };
      if (b.type === 'thinking') return { type: 'thinking', thinking: b.text ?? '', signature: b.signature ?? '' };
      return { type: 'text', text: b.text ?? '' };
    });
    const usage = toUsage(rawUsage);
    return { task: req.task, model, stopReason, content, usage, costUsd: costOf(model, usage), ms: Date.now() - t0 };
  }

  async function* streamEvents(req: LlmRequest): AsyncGenerator<LlmStreamEvent, LlmResponse, void> {
    // El respaldo solo aplica mientras no se haya entregado texto: después no se
    // puede reintentar sin repetir lo que el cliente ya recibió.
    const models = modelsOf(req);
    let lastErr: unknown = null;
    for (const model of models) {
      const t0 = Date.now();
      let emitted = false;
      const fallbackFrom = model !== req.model ? { fallbackFrom: req.model } : {};
      try {
        const gen = invokeStream(req, model);
        let step = await gen.next();
        while (!step.done) {
          emitted = true;
          yield step.value;
          step = await gen.next();
        }
        const res = step.value;
        record({ task: req.task, model: res.model, stopReason: res.stopReason, usage: res.usage, costUsd: res.costUsd, ms: res.ms, ok: true, ...fallbackFrom });
        return res;
      } catch (err) {
        if ((err as Error)?.name === 'LlmBudgetError' || err instanceof LlmCapabilityError) throw err;
        const message = (err as Error)?.message ?? String(err);
        const partial = (err as { usage?: LlmUsage })?.usage;
        record({ task: req.task, model, stopReason: 'error', usage: partial ?? { ...ZERO_USAGE }, costUsd: partial ? costOf(model, partial) : null, ms: Date.now() - t0, ok: false, error: message.slice(0, 300), ...fallbackFrom });
        if (emitted) throw err;
        lastErr = err;
        warn(`[llm] ${req.task}: el stream de ${model} no arrancó: ${message}`);
      }
    }
    throw lastErr ?? new Error(`[llm] ${req.task}: ningún modelo abrió el stream`);
  }

  return {
    create: (req) => withFallback(req, async (model) => {
      const res = await invoke(req, model);
      return { out: res, res };
    }),

    streamEvents,

    async stream(req, onText) {
      const gen = streamEvents(req);
      let step = await gen.next();
      while (!step.done) {
        onText?.(step.value.text);
        step = await gen.next();
      }
      return step.value;
    },

    structured<T = unknown>(req: StructuredRequest<T>) {
      const { tool, validate, ...rest } = req;
      const full: LlmRequest = { ...rest, tools: [tool], forceTool: tool.name };
      return withFallback(full, async (model) => {
        const res = await invoke(full, model);
        // Los fallos de aquí abajo llevan la respuesta para que el registro conserve los tokens gastados.
        const fail = (err: Error) => Object.assign(err, { response: res });
        if (res.stopReason !== 'end_turn' && res.stopReason !== 'tool_use') throw fail(new LlmStopError(model, res.stopReason));
        const input = toolInputOf(res, tool.name);
        if (input === undefined) throw fail(new LlmNoToolUseError(model, tool.name, res.stopReason));
        let value: T;
        try {
          value = validate ? validate(input) : (input as T);
        } catch (err) {
          throw fail(err as Error);
        }
        return { out: { value, response: res }, res };
      });
    },
  };
}
