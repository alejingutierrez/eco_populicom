// Qué acepta cada modelo de Claude en Bedrock y cuánto cuesta (AI-01, P1).
//
// Quien llama a `llm/client` no necesita saber nada de esto: pide «responde con
// esta herramienta» o «esfuerzo bajo» y el cliente arma el cuerpo que el modelo
// acepta. Un modelo nuevo se da de alta aquí y en ningún otro sitio.

export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelCaps {
  /** Familia normalizada: `opus-4-6`, `sonnet-5-5`, `haiku-4-5`… */
  family: string;
  /** Acepta `tool_choice` forzado (`tool` / `any`). Si no, va `auto` y la herramienta se pide en el prompt. */
  forcedToolChoice: boolean;
  /** Acepta `temperature`. Si no, el cliente la descarta en silencio. */
  sampling: boolean;
  /** Acepta `output_config.effort`. */
  effort: boolean;
  /** Acepta `thinking: {type: 'adaptive'}` (con `display`). */
  adaptiveThinking: boolean;
  /** Razona siempre: el razonamiento cuenta dentro de `max_tokens` y se cobra como salida. */
  alwaysThinks: boolean;
  /** Acepta `output_config.format` (salida estructurada) y `strict: true` en herramientas. */
  structuredOutput: boolean;
  /** Tokens mínimos de un prefijo para que la caché lo guarde. Por debajo, no cachea y no avisa. */
  cacheMinTokens: number;
}

type CapsRow = Omit<ModelCaps, 'family'>;

// Fuente: guía de migración de Anthropic (nov-2026) y lo medido en Bedrock el
// 2-dic-2026 (Opus 5.5 y Sonnet 5.5 devuelven 400 con tool_choice forzado y con
// temperature). `scripts/qa/llm-smoke.ts` comprueba cada fila contra Bedrock.
const CAPS: Record<string, CapsRow> = {
  'opus-5-5':   { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'sonnet-5-5': { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'haiku-5-5':  { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'fable-5-2':  { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'fable-5-1':  { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'mythos-5-2': { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'mythos-5-1': { forcedToolChoice: false, sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'fable-5':    { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'opus-5':     { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 512 },
  'sonnet-5':   { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: true,  structuredOutput: true,  cacheMinTokens: 1024 },
  'opus-4-8':   { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: false, structuredOutput: true,  cacheMinTokens: 1024 },
  'opus-4-7':   { forcedToolChoice: true,  sampling: false, effort: true,  adaptiveThinking: true,  alwaysThinks: false, structuredOutput: true,  cacheMinTokens: 2048 },
  // Integración antigua de Bedrock: salida estructurada sin confirmar → se usa herramienta forzada.
  'opus-4-6':   { forcedToolChoice: true,  sampling: true,  effort: true,  adaptiveThinking: true,  alwaysThinks: false, structuredOutput: false, cacheMinTokens: 4096 },
  'sonnet-4-6': { forcedToolChoice: true,  sampling: true,  effort: true,  adaptiveThinking: true,  alwaysThinks: false, structuredOutput: false, cacheMinTokens: 1024 },
  'haiku-4-5':  { forcedToolChoice: true,  sampling: true,  effort: false, adaptiveThinking: false, alwaysThinks: false, structuredOutput: false, cacheMinTokens: 4096 },
};

/**
 * Un modelo que no está en la tabla se trata como los más nuevos (sin
 * tool_choice forzado, sin temperature): es hacia donde va la API, y si la
 * suposición falla Bedrock responde 400 a la vista, no un resultado raro.
 */
const UNKNOWN_CAPS: CapsRow = {
  forcedToolChoice: false, sampling: false, effort: true, adaptiveThinking: true, alwaysThinks: true, structuredOutput: true, cacheMinTokens: 512,
};

/**
 * `us.anthropic.claude-opus-4-6-v1` → `opus-4-6`;
 * `us.anthropic.claude-haiku-4-5-20251001-v1:0` → `haiku-4-5`; `claude-opus-5` → `opus-5`.
 * `null` si el ID no es de Claude.
 */
export function modelFamily(modelId: string): string | null {
  const m = /claude-(opus|sonnet|haiku|fable|mythos)-(\d)(?:-(\d))?(?!\d)/.exec(modelId);
  if (!m) return null;
  return m[3] !== undefined ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
}

export function isKnownModel(modelId: string): boolean {
  const f = modelFamily(modelId);
  return !!f && f in CAPS;
}

export function capsOf(modelId: string): ModelCaps {
  const family = modelFamily(modelId);
  if (family && CAPS[family]) return { family, ...CAPS[family] };
  return { family: family ?? modelId, ...UNKNOWN_CAPS };
}

// ---- Precios -------------------------------------------------------------------

export interface ModelPrice {
  /** USD por millón de tokens. */
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  /** `factura`: sale de dividir costo entre tokens en Cost Explorer. `derivado`: lista de Anthropic × 1.10. */
  source: 'factura' | 'derivado';
}

/**
 * Precios de Bedrock con perfil `us.*` (10 % sobre la lista de Anthropic).
 * Corte: factura de sep–nov 2026 de la cuenta 863956448838 (2-dic-2026).
 * Donde la factura no trae un renglón (p. ej. caché en Opus 4.6, que nunca se
 * usó), el precio es la regla de lista: escritura 5 min ×1.25, 1 h ×2, lectura ×0.1.
 * Haiku 5.5 cobra más por encima de 100 mil tokens de prompt; aquí no se modela.
 */
export const LLM_PRICING_VERSION = '2026-12-02';

const PRICES: Record<string, ModelPrice> = {
  'opus-5-5':   { input: 4.4,  output: 22,   cacheWrite5m: 5.5,    cacheWrite1h: 8.8,  cacheRead: 0.22,  source: 'factura' },
  'sonnet-5-5': { input: 2.2,  output: 11,   cacheWrite5m: 2.75,   cacheWrite1h: 4.4,  cacheRead: 0.11,  source: 'factura' },
  'haiku-5-5':  { input: 0.11, output: 0.55, cacheWrite5m: 0.1375, cacheWrite1h: 0.22, cacheRead: 0.011, source: 'factura' },
  'opus-5':     { input: 5.5,  output: 27.5, cacheWrite5m: 6.875,  cacheWrite1h: 11,   cacheRead: 0.55,  source: 'factura' },
  'opus-4-8':   { input: 5.5,  output: 27.5, cacheWrite5m: 6.875,  cacheWrite1h: 11,   cacheRead: 0.55,  source: 'factura' },
  'opus-4-7':   { input: 5.5,  output: 27.5, cacheWrite5m: 6.875,  cacheWrite1h: 11,   cacheRead: 0.55,  source: 'derivado' },
  'opus-4-6':   { input: 5.5,  output: 27.5, cacheWrite5m: 6.875,  cacheWrite1h: 11,   cacheRead: 0.55,  source: 'factura' },
  'sonnet-5':   { input: 2.2,  output: 11,   cacheWrite5m: 2.75,   cacheWrite1h: 4.4,  cacheRead: 0.22,  source: 'factura' },
  'sonnet-4-6': { input: 3.3,  output: 16.5, cacheWrite5m: 4.125,  cacheWrite1h: 6.6,  cacheRead: 0.33,  source: 'factura' },
  'haiku-4-5':  { input: 1.1,  output: 5.5,  cacheWrite5m: 1.375,  cacheWrite1h: 2.2,  cacheRead: 0.11,  source: 'factura' },
};

/** Precio del modelo, o `null` si no hay cifra confiable (el costo de esa llamada queda sin estimar). */
export function priceOf(modelId: string): ModelPrice | null {
  const family = modelFamily(modelId);
  return family ? PRICES[family] ?? null : null;
}
