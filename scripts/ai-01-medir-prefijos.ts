/**
 * AI-01 (cierre) · ¿Qué prefijos alcanzan el mínimo de caché de su modelo?
 * Hace dos llamadas idénticas por prefijo con una mención inventada y reporta
 * lo que Bedrock escribió y leyó de caché. No lee ni escribe en producción.
 *
 *   set -a && source .env && set +a
 *   node_modules/.bin/tsx scripts/ai-01-medir-prefijos.ts
 */
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { AGENCY_NLP_CONTEXT, TOPIC_ROUTING_RULES, TOPICS_BY_AGENCY } from '../packages/shared/src';
import { cachedText, createLlm, type LlmUsageRecord } from '../packages/shared/src/llm';
import { LEGACY_ROUTING_RULES, buildClassificationPromptParts, buildClassifyTool, type BuildPromptInput } from '../infra/lambda/lib/classification-rubric';
import { COMPOSER_EMAIL_SYSTEM_BASE, COMPOSER_WEB_SYSTEM_BASE, ROLE_SUFFIX, teamRulesFor } from '../packages/shared/src/composer/prompts';
import { CHAT_SYSTEM_PROMPT } from '../packages/shared/src/prompts/chat';

const OPUS46 = 'us.anthropic.claude-opus-4-6-v1';
const SONNET46 = 'us.anthropic.claude-sonnet-4-6';
const OPUS55 = 'us.anthropic.claude-opus-5-5';
const NAMES: Record<string, string> = { ddecpr: 'Departamento de Desarrollo Económico y Comercio', df: 'Departamento de la Familia', gobernadora: 'Gobernadora de Puerto Rico' };

let last: LlmUsageRecord | null = null;
const llm = createLlm(new BedrockRuntimeClient({ region: 'us-east-1' }), { onUsage: (r) => { last = r; }, warn: () => {} });
const OK_TOOL = { name: 'ok', description: 'Confirma.', input_schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } };

async function probe(label: string, model: string, system: string, tool: { name: string; description?: string; input_schema: Record<string, unknown> }, user: string) {
  const row: string[] = [];
  for (let i = 0; i < 2; i++) {
    last = null;
    try {
      await llm.create({ task: 'script.medir-prefijos', model, maxTokens: 300, messages: [{ role: 'user', content: user }], system: [cachedText(system)], tools: [tool], forceTool: tool.name });
    } catch (e) { row.push(`error: ${(e as Error).message.slice(0, 80)}`); continue; }
    const u = last!.usage;
    row.push(`nueva ${u.inputNew} · escrita ${u.cacheWrite5m} · leída ${u.cacheRead}`);
  }
  console.log(`${label.padEnd(34)} ${model.split('.').pop()!.padEnd(22)} chars ${String(system.length).padStart(6)} | 1ª: ${row[0]} | 2ª: ${row[1]}`);
}

async function main() {
  for (const slug of ['ddecpr', 'df', 'gobernadora']) {
    for (const rubric of ['legacy', 'v2'] as const) {
      const input: BuildPromptInput = {
        mention: { title: 'Prueba de medición', snippet: 'Texto inventado para medir el prefijo.', contentSourceName: 'prueba', domain: 'example.com', author: 'n/a', date: '2026-12-13', sentiment: 'neutral' },
        agency: { slug, name: NAMES[slug] }, fullText: null, textLimit: 8000,
        catalog: { agencyTopics: TOPICS_BY_AGENCY[slug] ?? [], agencyContext: AGENCY_NLP_CONTEXT[slug], routingRules: TOPIC_ROUTING_RULES[slug] ?? LEGACY_ROUTING_RULES },
        rubric, kind: null,
      };
      const parts = buildClassificationPromptParts(input);
      await probe(`clasificación ${slug} ${rubric}`, OPUS46, parts.system, buildClassifyTool(rubric), parts.user);
    }
  }
  const emailSystem = `${COMPOSER_EMAIL_SYSTEM_BASE}\n\n${teamRulesFor({ editorial: true })}\n\n${ROLE_SUFFIX.writer}`;
  const webSystem = `${COMPOSER_WEB_SYSTEM_BASE}\n\n${teamRulesFor(null)}\n\n${ROLE_SUFFIX.writer}`;
  await probe('motor correo (redactor)', OPUS46, emailSystem, OK_TOOL, 'Confirma con ok=true.');
  await probe('motor correo (revisor final)', OPUS55, emailSystem, OK_TOOL, 'Confirma con ok=true.');
  await probe('motor web (redactor)', OPUS46, webSystem, OK_TOOL, 'Confirma con ok=true.');
  await probe('chat', OPUS46, CHAT_SYSTEM_PROMPT, OK_TOOL, 'Confirma con ok=true.');
  await probe('chat', SONNET46, CHAT_SYSTEM_PROMPT, OK_TOOL, 'Confirma con ok=true.');
}
main().catch((e) => { console.error(e); process.exit(1); });
