/**
 * Humo de la conexión única (`packages/shared/src/llm`) contra Bedrock REAL.
 * No toca la base de datos ni envía nada. Cuesta centavos.
 *
 *   set -a && source .env && set +a
 *   node_modules/.bin/tsx scripts/qa/llm-smoke.ts [--model=<id>,<id>]
 *
 * Por cada modelo comprueba:
 *   1. La tabla de `models.ts` contra el servicio: manda a mano `tool_choice`
 *      forzado y `temperature` y espera 200 o 400 según diga la tabla.
 *   2. `structured` (respuesta por herramienta) con el cuerpo que arma la pieza.
 *   3. `stream` de texto.
 *   4. Salida estructurada (`outputSchema`) donde la tabla dice que se admite.
 *   5. Caché: dos llamadas con el mismo prefijo; la segunda debe leer de caché
 *      si el prefijo supera el mínimo del modelo.
 *
 * Sale con código 1 si algo no coincide.
 */
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { cachedText, capsOf, createLlm, jsonOf, textOf, approxTokens, type LlmUsageRecord } from '../../packages/shared/src/llm';

const DEFAULT_MODELS = [
  'us.anthropic.claude-opus-4-6-v1',
  'us.anthropic.claude-sonnet-4-6',
  'us.anthropic.claude-haiku-4-5-20251001-v1:0',
  'us.anthropic.claude-opus-5-5',
  'us.anthropic.claude-sonnet-5-5',
  'us.anthropic.claude-haiku-5-5',
];

const arg = process.argv.find((a) => a.startsWith('--model='));
const MODELS = arg ? arg.slice('--model='.length).split(',') : DEFAULT_MODELS;

const client = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
const records: LlmUsageRecord[] = [];
const llm = createLlm(client, { onUsage: (r) => records.push(r), warn: () => {} });

const TOOL = {
  name: 'clasificar',
  description: 'Entrega la clasificación del texto.',
  input_schema: {
    type: 'object',
    properties: { sentimiento: { type: 'string', enum: ['negativo', 'neutral', 'positivo'] } },
    required: ['sentimiento'],
    additionalProperties: false,
  },
};
const TEXTO = 'Texto: «El servicio de agua volvió a fallar en Bayamón y nadie responde».';

/** Prefijo estable de ~1,500 tokens: cachea en los 5.x (mínimo 512) y en Sonnet 4.6 (1,024); no en Opus 4.6 ni Haiku 4.5 (4,096). */
const PREFIX = Array.from({ length: 60 }, (_, i) => `Regla ${i + 1}: clasifica el sentimiento por lo que dice el texto y no por el tema que trata; un hecho adverso narrado sin juicio es neutral.`).join('\n');

let failures = 0;
function check(model: string, label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`  ${ok ? 'ok ' : 'FALLA'}  ${label}${detail ? ` · ${detail}` : ''}`);
}

async function rawStatus(model: string, extra: Record<string, unknown>): Promise<number> {
  try {
    await client.send(new InvokeModelCommand({
      modelId: model, contentType: 'application/json', accept: 'application/json',
      body: JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', max_tokens: 2000, messages: [{ role: 'user', content: TEXTO }], ...extra }),
    }));
    return 200;
  } catch (err) {
    return (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? -1;
  }
}

async function main(): Promise<void> {
  for (const model of MODELS) {
    const caps = capsOf(model);
    console.log(`\n${model}  (${caps.family})`);

    // 1. La tabla contra el servicio.
    const forced = await rawStatus(model, { tools: [TOOL], tool_choice: { type: 'tool', name: TOOL.name } });
    check(model, `tool_choice forzado: tabla dice ${caps.forcedToolChoice ? 'sí' : 'no'}`, (forced === 200) === caps.forcedToolChoice, `HTTP ${forced}`);
    const temp = await rawStatus(model, { temperature: 0 });
    check(model, `temperature: tabla dice ${caps.sampling ? 'sí' : 'no'}`, (temp === 200) === caps.sampling, `HTTP ${temp}`);

    // 2. Respuesta por herramienta, como la pide cualquier tarea.
    try {
      const { value, response } = await llm.structured<{ sentimiento: string }>({
        task: 'smoke.structured', model, maxTokens: 2000, temperature: 0,
        system: 'Eres un analista de conversación pública de Puerto Rico.',
        messages: [{ role: 'user', content: TEXTO }], tool: TOOL,
      });
      check(model, 'structured', value?.sentimiento === 'negativo', `${JSON.stringify(value)} · ${response.usage.inputNew}+${response.usage.output} tokens`);
    } catch (err) {
      check(model, 'structured', false, (err as Error).message.slice(0, 160));
    }

    // 3. Streaming de texto.
    try {
      let parts = 0;
      const res = await llm.stream(
        { task: 'smoke.stream', model, maxTokens: 2000, temperature: 0.3, messages: [{ role: 'user', content: 'Responde solo con la palabra: listo' }] },
        () => { parts++; },
      );
      check(model, 'stream', /listo/i.test(textOf(res)) && parts > 0, `«${textOf(res).trim().slice(0, 40)}» en ${parts} partes`);
    } catch (err) {
      check(model, 'stream', false, (err as Error).message.slice(0, 160));
    }

    // 4. Salida estructurada.
    if (caps.structuredOutput) {
      try {
        const res = await llm.create({
          task: 'smoke.schema', model, maxTokens: 2000, messages: [{ role: 'user', content: TEXTO }],
          outputSchema: TOOL.input_schema,
        });
        const out = jsonOf(res) as { sentimiento?: string };
        check(model, 'outputSchema', out.sentimiento === 'negativo', JSON.stringify(out));
      } catch (err) {
        check(model, 'outputSchema', false, (err as Error).message.slice(0, 160));
      }
    }

    // 5. Caché de prefijo.
    try {
      const call = () => llm.structured({
        task: 'smoke.cache', model, maxTokens: 2000,
        system: [cachedText(PREFIX)], messages: [{ role: 'user', content: TEXTO }], tool: TOOL,
      });
      const first = await call();
      const second = await call();
      const expected = approxTokens(PREFIX) >= caps.cacheMinTokens;
      const read = second.response.usage.cacheRead;
      check(model, `caché: se espera ${expected ? 'lectura' : 'nada (prefijo bajo el mínimo)'}`, expected ? read > 0 : read === 0,
        `1ª escribe ${first.response.usage.cacheWrite5m + first.response.usage.cacheWrite1h}, 2ª lee ${read} (mínimo ${caps.cacheMinTokens})`);
    } catch (err) {
      check(model, 'caché', false, (err as Error).message.slice(0, 160));
    }
  }

  const cost = records.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  console.log(`\n${records.length} llamadas por la pieza · costo registrado $${cost.toFixed(4)} · ${failures} fallas`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
