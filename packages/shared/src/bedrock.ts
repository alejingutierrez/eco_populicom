/**
 * LEGADO (AI-01). Envoltura de compatibilidad sobre la conexión única
 * (`./llm`). No hace llamadas propias a Bedrock: `invokeClaude`,
 * `invokeClaudeWithTool` e `invokeClaudeStream` conservan su firma y delegan
 * en `createLlm`, que arma el cuerpo que cada modelo acepta (4.6 y 5.x) y
 * registra tarea, modelo, tokens y costo.
 *
 * Código nuevo: usar `createLlm` de `@eco/shared/src/llm` directamente.
 *
 * El cliente Bedrock se pasa por dependency injection y el SDK se importa en
 * dinámico dentro de `./llm/client`, para que el bundler de Next.js no intente
 * resolver `@aws-sdk/client-bedrock-runtime` (que no es dep de apps/web).
 */
import { createLlm, textOf } from './llm/client';
import { capsOf } from './llm/models';
import type { LlmUsage } from './llm/usage';

// Estructural y `any`-friendly: el caller pasa su propia instancia ya tipada
// (típicamente `BedrockRuntimeClient` de @aws-sdk/client-bedrock-runtime).
// Aquí solo necesitamos `.send(cmd)`; el SDK garantiza la firma real.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BedrockClientLike = { send: (cmd: any) => Promise<any> };

export interface InvokeClaudeOptions {
  /** Cliente `BedrockRuntimeClient` ya construido por el caller. */
  client: BedrockClientLike;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  /** Primer modelo a intentar. Default: claude-opus-4-6. */
  primaryModel?: string;
  /** Fallback cuando el primario falla. Default: claude-sonnet-4-6. Pasa null para deshabilitar. */
  fallbackModel?: string | null;
  /** 0..1; default 0 — determinismo casi total para insights y briefings. Los modelos 5.x la ignoran. */
  temperature?: number;
  /** Nombre de la tarea para el registro de uso (`ai-tasks.briefing`, `web.chat`…). */
  task?: string;
}

export const DEFAULT_PRIMARY_MODEL = 'us.anthropic.claude-opus-4-6-v1';
export const DEFAULT_FALLBACK_MODEL = 'us.anthropic.claude-sonnet-4-6';

export interface InvokeClaudeWithToolOptions<TInput> extends InvokeClaudeOptions {
  /**
   * Tool definition. El modelo SIEMPRE retorna su respuesta como `input` de
   * este tool (forzado por `tool_choice`). Esto elimina el problema de
   * `JSON.parse` sobre texto crudo con comillas o saltos sin escapar.
   */
  tool: {
    name: string;
    description?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    input_schema: Record<string, any>;
  };
  /** Validación opcional sobre el input antes de retornar (lanza si falla). */
  validate?: (input: unknown) => TInput;
}

/**
 * Invoca Claude forzando una respuesta vía tool-use con input_schema. Devuelve
 * el `input` ya estructurado del tool_use block (no JSON crudo).
 *
 * Ventaja vs invokeClaude(): el modelo no puede romper el parser con comillas
 * o saltos de línea no escapados — Bedrock garantiza shape del tool_use. Es
 * el método preferido para cualquier output estructurado nuevo.
 */
/**
 * @deprecated La regla vive en la tabla de `./llm/models` (`capsOf(model).forcedToolChoice`).
 */
export function rejectsForcedToolChoice(modelId: string): boolean {
  return !capsOf(modelId).forcedToolChoice;
}

function orderedModels(opts: { primaryModel?: string; fallbackModel?: string | null }): { primary: string; fallbacks: string[] } {
  const primary = opts.primaryModel ?? DEFAULT_PRIMARY_MODEL;
  const fallback = opts.fallbackModel === undefined ? DEFAULT_FALLBACK_MODEL : opts.fallbackModel;
  return { primary, fallbacks: fallback && fallback !== primary ? [fallback] : [] };
}

/** @deprecated Usar `createLlm(client).structured(...)` de `@eco/shared/src/llm`. */
export async function invokeClaudeWithTool<TInput = unknown>(
  opts: InvokeClaudeWithToolOptions<TInput>,
): Promise<TInput> {
  const { primary, fallbacks } = orderedModels(opts);
  const { value } = await createLlm(opts.client, { warn: (m) => console.warn(m.replace('[llm]', '[bedrock]')) }).structured<TInput>({
    task: opts.task ?? `legacy.tool.${opts.tool.name}`,
    model: primary,
    fallbackModels: fallbacks,
    maxTokens: opts.maxTokens,
    system: opts.systemPrompt,
    messages: [{ role: 'user', content: opts.userPrompt }],
    temperature: opts.temperature ?? 0,
    // La conexión antigua siempre mandó `description` (vacía si faltaba): se conserva.
    tool: { ...opts.tool, description: opts.tool.description ?? '' },
    validate: opts.validate,
  });
  return value;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface InvokeClaudeStreamOptions extends Omit<InvokeClaudeOptions, 'userPrompt'> {
  /** Prompt de un solo turno. Se ignora si se pasa `messages`. */
  userPrompt?: string;
  /** Historial conversacional completo (multi-turno). Tiene prioridad sobre `userPrompt`. */
  messages?: ChatTurn[];
  /** Callback con el uso de tokens cuando el modelo lo reporta (message_start/message_delta). */
  onUsage?: (usage: { inputTokens?: number; outputTokens?: number }) => void;
}

/**
 * Invoca Claude en modo streaming (`InvokeModelWithResponseStream`) y va
 * haciendo `yield` de los deltas de texto a medida que llegan — para un chat
 * token-por-token. El fallback Opus→Sonnet solo aplica si el `send()` inicial
 * falla: una vez el stream arrancó no se puede reintentar sin re-emitir tokens
 * ya enviados al cliente.
 *
 * Importa el SDK con `await import(...)` por la misma razón que invokeClaude
 * (no arrastrar `@aws-sdk/client-bedrock-runtime` al grafo de webpack de
 * apps/web). Requiere el permiso IAM `bedrock:InvokeModelWithResponseStream`
 * (distinto de `bedrock:InvokeModel`) en el rol que ejecuta.
 */
export async function* invokeClaudeStream(
  opts: InvokeClaudeStreamOptions,
): AsyncGenerator<string, void, unknown> {
  const { primary, fallbacks } = orderedModels(opts);
  const messages = opts.messages && opts.messages.length > 0
    ? opts.messages.map((m) => ({ role: m.role, content: m.content }))
    : [{ role: 'user' as const, content: opts.userPrompt ?? '' }];

  const gen = createLlm(opts.client, { warn: (m) => console.warn(m.replace('[llm]', '[bedrock]')) }).streamEvents({
    task: opts.task ?? 'legacy.stream',
    model: primary,
    fallbackModels: fallbacks,
    maxTokens: opts.maxTokens,
    system: opts.systemPrompt,
    messages,
    temperature: opts.temperature ?? 0,
  });

  // try/finally para que onUsage SIEMPRE reporte lo acumulado, incluso si el
  // stream se corta a mitad: el caller registra los tokens en la rama de error.
  let usage: LlmUsage | undefined;
  try {
    let step = await gen.next();
    while (!step.done) {
      yield step.value.text;
      step = await gen.next();
    }
    usage = step.value.usage;
  } catch (err) {
    usage = (err as { usage?: LlmUsage })?.usage;
    throw err;
  } finally {
    // `inputTokens` suma lo leído y escrito en caché: es el total de entrada, como antes de que hubiera caché.
    if (opts.onUsage) {
      opts.onUsage(usage
        ? { inputTokens: usage.inputNew + usage.cacheRead + usage.cacheWrite5m + usage.cacheWrite1h, outputTokens: usage.output }
        : { inputTokens: undefined, outputTokens: undefined });
    }
  }
}

/**
 * Invoca Claude. Devuelve el texto crudo (ya sin code fences de markdown).
 * Lanza si todos los modelos fallan. El caller hace el JSON.parse y maneja
 * fallback semántico (e.g. "Resumen no disponible") cuando lo deseable es no
 * romper el flujo.
 *
 * Prefer invokeClaudeWithTool() para nuevos callers — JSON crudo se rompe con
 * comillas/saltos no escapados.
 */
/** @deprecated Usar `createLlm(client).create(...)` de `@eco/shared/src/llm`. */
export async function invokeClaude(opts: InvokeClaudeOptions): Promise<string> {
  const { primary, fallbacks } = orderedModels(opts);
  const res = await createLlm(opts.client, { warn: (m) => console.warn(m.replace('[llm]', '[bedrock]')) }).create({
    task: opts.task ?? 'legacy.text',
    model: primary,
    fallbackModels: fallbacks,
    maxTokens: opts.maxTokens,
    system: opts.systemPrompt,
    messages: [{ role: 'user', content: opts.userPrompt }],
    temperature: opts.temperature ?? 0,
  });
  // `textOf` salta los bloques de razonamiento que los modelos 5.x ponen antes del texto.
  return textOf(res).replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
}
