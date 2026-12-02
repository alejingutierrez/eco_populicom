// Ayudantes de caché de prompts (AI-01, P1).
//
// La caché funciona por prefijo: Bedrock guarda todo lo que hay hasta un
// `cache_control` y lo cobra a ~10 % la próxima vez, siempre que el prefijo sea
// idéntico byte a byte. El orden de render es herramientas → system → mensajes.
// Regla: lo estable primero (reglas, catálogo, manual), lo variable (la
// mención, la fecha, un ID de corrida) después del último punto de corte.

import { capsOf } from './models';
import type { LlmContentBlock, LlmMessage } from './client';

export type CacheTtl = '5m' | '1h';

/** Bloque de texto con punto de corte de caché al final. */
export function cachedText(text: string, ttl: CacheTtl = '5m'): LlmContentBlock {
  return { type: 'text', text, cache_control: ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' } };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ISO_INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Lanza si un texto que va a un prefijo cacheado trae algo que cambia en cada
 * llamada (un UUID o una marca de tiempo): invalidaría la caché sin avisar.
 * Para prefijos que deben ser iguales entre corridas (reglas, manuales).
 */
export function assertStablePrefix(label: string, text: string): void {
  if (UUID.test(text)) throw new Error(`llm/cache: ${label} contiene un UUID; no va en un prefijo cacheado`);
  if (ISO_INSTANT.test(text)) throw new Error(`llm/cache: ${label} contiene una marca de tiempo; no va en un prefijo cacheado`);
}

/**
 * Pone un punto de corte en el último bloque del último mensaje. Devuelve
 * copias: no edita los turnos anteriores.
 */
export function withTurnBreakpoint(messages: LlmMessage[], ttl: CacheTtl = '5m'): LlmMessage[] {
  if (messages.length === 0) return messages;
  const idx = messages.length - 1;
  const last = messages[idx];
  const blocks: LlmContentBlock[] = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : [...last.content];
  if (blocks.length === 0) return messages;
  const tail = blocks[blocks.length - 1];
  // Solo texto y resultados de herramienta admiten punto de corte.
  if (tail.type !== 'text' && tail.type !== 'tool_result') return messages;
  blocks[blocks.length - 1] = { ...tail, cache_control: ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' } };
  return [...messages.slice(0, idx), { ...last, content: blocks }];
}

/**
 * Estimación gruesa de tokens de un texto en español. Medido el 2-dic-2026 con
 * el mismo texto: ≈ 3.4 caracteres por token en los 4.6 y ≈ 2.4 en los 5.5
 * (los 5.x cuentan ~39 % más tokens). 3.2 queda del lado prudente para los 5.x.
 */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 3.2);
}

/**
 * ¿El prefijo alcanza el mínimo que el modelo cachea? Opus 4.6 y Haiku 4.5
 * piden 4,096 tokens; los 5.x, 512. Por debajo, la API acepta el
 * `cache_control` y no guarda nada.
 */
export function prefixIsCacheable(modelId: string, prefixText: string): boolean {
  return approxTokens(prefixText) >= capsOf(modelId).cacheMinTokens;
}
