import { invokeClaude, invokeClaudeStream, invokeClaudeWithTool, rejectsForcedToolChoice } from '@eco/shared/src/llm';
import { RuntimeLLM } from '@eco/shared/src/advisor/llm';
import { createBedrockComposerLlm } from '@eco/shared/src/composer/bedrock-llm';
import { buildRuntimeBody, type AdvisorRequest } from '@eco/shared/src/advisor/llm';
import {
  buildBody,
  capsOf,
  createLlm,
  modelFamily,
  isKnownModel,
  priceOf,
  textOf,
  jsonOf,
  toUsage,
  costOf,
  cacheReadShare,
  UsageLedger,
  LlmBudgetError,
  LlmCapabilityError,
  LlmStopError,
  LlmNoToolUseError,
  cachedText,
  assertStablePrefix,
  withTurnBreakpoint,
  prefixIsCacheable,
  forceToolInstruction,
  type LlmRequest,
  type LlmUsageRecord,
} from '@eco/shared/src/llm';

const OPUS46 = 'us.anthropic.claude-opus-4-6-v1';
const SONNET46 = 'us.anthropic.claude-sonnet-4-6';
const OPUS55 = 'us.anthropic.claude-opus-5-5';
const SONNET55 = 'us.anthropic.claude-sonnet-5-5';
const HAIKU55 = 'us.anthropic.claude-haiku-5-5';
const HAIKU45 = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

const TOOL = {
  name: 'emit',
  description: 'Entrega el resultado.',
  input_schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
};

type Sent = { modelId: string; body: Record<string, unknown> };

/** Cliente falso: responde con lo que diga `reply(modelId, n)` y guarda lo enviado. */
function fakeClient(reply: (modelId: string, n: number) => unknown) {
  const sent: Sent[] = [];
  return {
    sent,
    client: {
      send: async (cmd: { input: { modelId: string; body: string } }) => {
        sent.push({ modelId: cmd.input.modelId, body: JSON.parse(cmd.input.body) });
        const out = reply(cmd.input.modelId, sent.length);
        if (out instanceof Error) throw out;
        return { body: Buffer.from(JSON.stringify(out), 'utf8') };
      },
    },
  };
}

function fakeStreamClient(reply: (modelId: string) => unknown[] | Error) {
  const sent: Sent[] = [];
  return {
    sent,
    client: {
      send: async (cmd: { input: { modelId: string; body: string } }) => {
        sent.push({ modelId: cmd.input.modelId, body: JSON.parse(cmd.input.body) });
        const events = reply(cmd.input.modelId);
        if (events instanceof Error) throw events;
        async function* body() {
          for (const ev of events as unknown[]) {
            if (ev instanceof Error) throw ev;
            yield { chunk: { bytes: Buffer.from(JSON.stringify(ev), 'utf8') } };
          }
        }
        return { body: body() };
      },
    },
  };
}

const toolReply = (input: unknown, extra: Record<string, unknown> = {}) => ({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: 'tu_1', name: 'emit', input }],
  usage: { input_tokens: 1000, output_tokens: 100 },
  ...extra,
});

describe('modelos', () => {
  test('familia a partir del ID de Bedrock', () => {
    expect(modelFamily(OPUS46)).toBe('opus-4-6');
    expect(modelFamily(HAIKU45)).toBe('haiku-4-5');
    expect(modelFamily(OPUS55)).toBe('opus-5-5');
    expect(modelFamily('us.anthropic.claude-opus-5')).toBe('opus-5');
    expect(modelFamily('global.anthropic.claude-sonnet-5-20260301-v1:0')).toBe('sonnet-5');
    expect(modelFamily('amazon.nova-2-multimodal-embeddings-v1:0')).toBeNull();
  });

  test('los modelos en uso hoy están en la tabla y tienen precio', () => {
    for (const m of [OPUS46, SONNET46, OPUS55, SONNET55, HAIKU55, HAIKU45]) {
      expect(isKnownModel(m)).toBe(true);
      expect(priceOf(m)).not.toBeNull();
    }
  });

  test('un modelo desconocido se trata como los más nuevos y queda sin precio', () => {
    const caps = capsOf('us.anthropic.claude-opus-9-9');
    expect(caps.forcedToolChoice).toBe(false);
    expect(caps.sampling).toBe(false);
    expect(priceOf('us.anthropic.claude-opus-9-9')).toBeNull();
  });

  test('mínimos de caché: 4,096 en Opus 4.6 y 512 en los 5.5', () => {
    expect(capsOf(OPUS46).cacheMinTokens).toBe(4096);
    expect(capsOf(OPUS55).cacheMinTokens).toBe(512);
    expect(capsOf(HAIKU55).cacheMinTokens).toBe(512);
  });
});

describe('cuerpo del request: igual que las conexiones que reemplaza', () => {
  // Cuerpos que enviaba `invokeClaudeWithTool` antes de AI-01 (main en d49eaae),
  // escritos a mano: son la referencia fija. El motor de correos depende de que no cambien.
  const legacy46 = (tool: Record<string, unknown>) => ({
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 900,
    system: 'Sistema.',
    messages: [{ role: 'user', content: 'Mensaje.' }],
    temperature: 0,
    tools: [tool],
    tool_choice: { type: 'tool', name: 'emit' },
  });
  const legacy55 = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 900,
    system: 'Sistema.',
    messages: [{ role: 'user', content: 'Mensaje.\n\nEntrega tu respuesta ÚNICAMENTE llamando a la herramienta `emit`. No escribas texto fuera de esa llamada.' }],
    tools: [TOOL],
    tool_choice: { type: 'auto' },
  };

  /** Lo que hoy envía la envoltura de legado, capturado con un cliente falso. */
  async function wrapperBody(model: string, tool: typeof TOOL | Omit<typeof TOOL, 'description'>) {
    const fake = fakeClient(() => toolReply({ ok: true }));
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await invokeClaudeWithTool({ task: 'prueba.tarea',
        client: fake.client, systemPrompt: 'Sistema.', userPrompt: 'Mensaje.', maxTokens: 900,
        primaryModel: model, fallbackModel: null, temperature: 0, tool,
      });
    } finally {
      log.mockRestore();
    }
    return fake.sent[0].body;
  }

  const req = (model: string, tool: LlmRequest['tools']): LlmRequest => ({
    task: 't', model, maxTokens: 900, system: 'Sistema.', messages: [{ role: 'user', content: 'Mensaje.' }],
    tools: tool, forceTool: 'emit', temperature: 0,
  });

  test.each([OPUS46, SONNET46, HAIKU45])('%s: mismo cuerpo que antes de AI-01', async (model) => {
    expect(buildBody(req(model, [TOOL]))).toEqual(legacy46(TOOL));
    expect(await wrapperBody(model, TOOL)).toEqual(legacy46(TOOL));
  });

  test.each([OPUS55, SONNET55])('%s: mismo cuerpo que antes de AI-01 (auto + instrucción, sin temperature)', async (model) => {
    expect(buildBody(req(model, [TOOL]))).toEqual(legacy55);
    expect(await wrapperBody(model, TOOL)).toEqual(legacy55);
  });

  test('herramienta sin descripción: va cadena vacía, como antes', async () => {
    const { description: _d, ...bare } = TOOL;
    expect(await wrapperBody(OPUS46, bare)).toEqual(legacy46({ ...bare, description: '' }));
  });

  test('mismo cuerpo que la conexión del asesor (esfuerzo, razonamiento resumido, caché, estricta)', () => {
    const advisorReq: AdvisorRequest = {
      model: SONNET55, effort: 'medium', maxTokens: 800,
      system: [{ type: 'text', text: 'constitución' }, { type: 'text', text: 'manual', cache_control: { type: 'ephemeral', ttl: '1h' } }],
      messages: [{ role: 'user', content: 'hola' }],
      tools: [{ name: 't', description: 'd', input_schema: { type: 'object', properties: {}, additionalProperties: false }, strict: true }],
    };
    const body = buildBody({
      task: 'advisor.camino1', model: advisorReq.model, maxTokens: advisorReq.maxTokens, effort: advisorReq.effort, thinking: 'summarized',
      system: advisorReq.system, messages: advisorReq.messages, tools: advisorReq.tools,
    });
    expect(body).toEqual(buildRuntimeBody(advisorReq));
  });

  test('salida estructurada del asesor: output_config.format', () => {
    const schema = { type: 'object', properties: { ruta: { type: 'string' } }, required: ['ruta'], additionalProperties: false };
    const advisorReq: AdvisorRequest = { model: HAIKU55, effort: 'low', maxTokens: 1000, messages: [{ role: 'user', content: 'x' }], outputSchema: schema };
    const body = buildBody({ task: 'advisor.triage', model: HAIKU55, maxTokens: 1000, effort: 'low', thinking: 'summarized', messages: advisorReq.messages, outputSchema: schema });
    expect(body).toEqual(buildRuntimeBody(advisorReq));
  });
});

describe('cuerpo del request: clasificador de menciones (eco-processor)', () => {
  // Cuerpo que enviaba el processor a mano antes de AI-01 (main en d49eaae).
  const classifyTool = { name: 'classify_mention', description: 'Registra la clasificación.', input_schema: { type: 'object', properties: {}, required: [] } };
  const req: LlmRequest = {
    task: 'processor.classify', model: OPUS46, maxTokens: 1024, temperature: 0.1,
    messages: [{ role: 'user', content: 'PROMPT' }], tools: [classifyTool], forceTool: 'classify_mention',
  };

  test('Opus 4.6 y Sonnet 4.6: idéntico al de antes', () => {
    for (const model of [OPUS46, SONNET46]) {
      expect(buildBody(req, model)).toEqual({
        anthropic_version: 'bedrock-2023-05-31',
        max_tokens: 1024,
        temperature: 0.1,
        messages: [{ role: 'user', content: 'PROMPT' }],
        tools: [classifyTool],
        tool_choice: { type: 'tool', name: 'classify_mention' },
      });
    }
  });

  test('una herramienta sin descripción se envía sin ese campo', () => {
    const { description: _d, ...bare } = classifyTool;
    expect((buildBody({ ...req, tools: [bare] }).tools as unknown[])[0]).toEqual(bare);
  });
});

describe('cuerpo del request: reglas por modelo', () => {
  const base: LlmRequest = { task: 't', model: OPUS46, maxTokens: 500, messages: [{ role: 'user', content: 'hola' }] };

  test('temperature solo llega a los modelos que la aceptan', () => {
    expect(buildBody({ ...base, temperature: 0.3 }).temperature).toBe(0.3);
    for (const m of [OPUS55, SONNET55, HAIKU55]) expect(buildBody({ ...base, model: m, temperature: 0.3 })).not.toHaveProperty('temperature');
  });

  test('sin temperature, effort ni thinking pedidos, no se envían', () => {
    const body = buildBody({ ...base, model: OPUS55 });
    expect(Object.keys(body).sort()).toEqual(['anthropic_version', 'max_tokens', 'messages']);
  });

  test('Haiku 5.5 conserva tool_choice forzado', () => {
    const body = buildBody({ ...base, model: HAIKU55, tools: [TOOL], forceTool: 'emit' });
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'emit' });
    expect(body.messages).toEqual(base.messages);
  });

  test('la instrucción de herramienta se añade como bloque si el mensaje viene en bloques', () => {
    const body = buildBody({
      ...base, model: OPUS55, tools: [TOOL], forceTool: 'emit',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'datos', cache_control: { type: 'ephemeral' } }] }],
    });
    expect(body.messages).toEqual([{ role: 'user', content: [
      { type: 'text', text: 'datos', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: forceToolInstruction('emit') },
    ] }]);
  });

  test('no edita el request de quien llama', () => {
    const messages = [{ role: 'user' as const, content: 'hola' }];
    buildBody({ ...base, model: OPUS55, tools: [TOOL], forceTool: 'emit', messages });
    expect(messages).toEqual([{ role: 'user', content: 'hola' }]);
  });

  test('strict y esfuerzo solo donde se admiten; xhigh baja a high en 4.6', () => {
    const strictTool = { ...TOOL, strict: true };
    expect((buildBody({ ...base, tools: [strictTool] }).tools as Array<Record<string, unknown>>)[0]).not.toHaveProperty('strict');
    expect((buildBody({ ...base, model: OPUS55, tools: [strictTool] }).tools as Array<Record<string, unknown>>)[0].strict).toBe(true);
    expect(buildBody({ ...base, effort: 'xhigh' }).output_config).toEqual({ effort: 'high' });
    expect(buildBody({ ...base, model: OPUS55, effort: 'xhigh' }).output_config).toEqual({ effort: 'xhigh' });
    expect(buildBody({ ...base, model: HAIKU45, effort: 'low' })).not.toHaveProperty('output_config');
  });

  test('errores de uso: forceTool fuera de tools, salida estructurada en 4.6', () => {
    expect(() => buildBody({ ...base, forceTool: 'emit' })).toThrow(LlmCapabilityError);
    expect(() => buildBody({ ...base, outputSchema: { type: 'object' } })).toThrow(/salida estructurada/);
    expect(() => buildBody({ ...base, model: OPUS55, tools: [TOOL], forceTool: 'emit', messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }))
      .toThrow(/último mensaje/);
  });
});

describe('structured', () => {
  const sreq = { task: 'prueba.estructurada', model: OPUS46, maxTokens: 900, system: 'S', messages: [{ role: 'user' as const, content: 'U' }], tool: TOOL };

  test('devuelve los argumentos de la herramienta y registra uso y costo', async () => {
    const records: LlmUsageRecord[] = [];
    const fake = fakeClient(() => toolReply({ ok: true }));
    const { value, response } = await createLlm(fake.client, { onUsage: (r) => records.push(r) }).structured<{ ok: boolean }>(sreq);
    expect(value).toEqual({ ok: true });
    expect(response.model).toBe(OPUS46);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ task: 'prueba.estructurada', model: OPUS46, ok: true, stopReason: 'tool_use' });
    // 1,000 de entrada a $5.50 y 100 de salida a $27.50 por millón.
    expect(records[0].costUsd).toBeCloseTo(0.0055 + 0.00275, 8);
  });

  test('respuesta cortada: prueba el respaldo y deja registrados los dos intentos', async () => {
    const records: LlmUsageRecord[] = [];
    const fake = fakeClient((modelId) => (modelId === OPUS46 ? toolReply({ ok: true }, { stop_reason: 'max_tokens' }) : toolReply({ ok: true })));
    const { response } = await createLlm(fake.client, { onUsage: (r) => records.push(r), warn: () => {} })
      .structured({ ...sreq, fallbackModels: [SONNET46] });
    expect(response.model).toBe(SONNET46);
    expect(fake.sent.map((s) => s.modelId)).toEqual([OPUS46, SONNET46]);
    expect(records.map((r) => [r.model, r.ok, r.stopReason])).toEqual([[OPUS46, false, 'max_tokens'], [SONNET46, true, 'tool_use']]);
    // El intento fallido conserva los tokens que sí se cobraron.
    expect(records[0].usage.inputNew).toBe(1000);
    expect(records[1].fallbackFrom).toBe(OPUS46);
  });

  test('sin respaldo, el corte se propaga con el texto que busca el motor de correos', async () => {
    const fake = fakeClient(() => toolReply({ ok: true }, { stop_reason: 'max_tokens' }));
    const p = createLlm(fake.client, { onUsage: null, warn: () => {} }).structured(sreq);
    await expect(p).rejects.toBeInstanceOf(LlmStopError);
    await expect(p).rejects.toThrow(/max_tokens.*truncated/);
  });

  test('el modelo contesta en texto sin llamar la herramienta', async () => {
    const fake = fakeClient(() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hola' }], usage: {} }));
    await expect(createLlm(fake.client, { onUsage: null, warn: () => {} }).structured(sreq)).rejects.toBeInstanceOf(LlmNoToolUseError);
  });

  test('ignora el bloque de razonamiento que precede a la herramienta', async () => {
    const fake = fakeClient(() => ({
      stop_reason: 'tool_use', usage: {},
      content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'tool_use', id: 'a', name: 'emit', input: { ok: false } }],
    }));
    const { value } = await createLlm(fake.client, { onUsage: null }).structured({ ...sreq, model: OPUS55 });
    expect(value).toEqual({ ok: false });
  });

  test('si validate lanza, se prueba el siguiente modelo', async () => {
    const fake = fakeClient((modelId) => toolReply({ ok: modelId === SONNET46 }));
    const { value } = await createLlm(fake.client, { onUsage: null, warn: () => {} }).structured<{ ok: boolean }>({
      ...sreq, fallbackModels: [SONNET46],
      validate: (i) => { if (!(i as { ok: boolean }).ok) throw new Error('inválido'); return i as { ok: boolean }; },
    });
    expect(value.ok).toBe(true);
  });

  test('error de Bedrock en todos los modelos: lanza el último', async () => {
    const fake = fakeClient((modelId) => new Error(`throttled ${modelId}`));
    await expect(createLlm(fake.client, { onUsage: null, warn: () => {} }).structured({ ...sreq, fallbackModels: [SONNET46] }))
      .rejects.toThrow(`throttled ${SONNET46}`);
  });
});

describe('create y texto', () => {
  test('textOf une los bloques de texto y salta el razonamiento', async () => {
    const fake = fakeClient(() => ({
      stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 },
      content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: 'Hola' }, { type: 'text', text: ' mundo' }],
    }));
    const res = await createLlm(fake.client, { onUsage: null }).create({ task: 't', model: OPUS55, maxTokens: 100, messages: [{ role: 'user', content: 'x' }] });
    expect(textOf(res)).toBe('Hola mundo');
  });

  test('jsonOf lanza si la respuesta no terminó', () => {
    const res = { task: 't', model: HAIKU55, stopReason: 'refusal', content: [], usage: toUsage({}), costUsd: 0, ms: 1 };
    expect(() => jsonOf(res)).toThrow(LlmStopError);
    expect(jsonOf({ ...res, stopReason: 'end_turn', content: [{ type: 'text', text: '{"a":1}' }] })).toEqual({ a: 1 });
  });

  test('un fallo del registro de uso no tumba la llamada', async () => {
    const fake = fakeClient(() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: {} }));
    const res = await createLlm(fake.client, { onUsage: () => { throw new Error('disco lleno'); } })
      .create({ task: 't', model: OPUS46, maxTokens: 10, messages: [{ role: 'user', content: 'x' }] });
    expect(textOf(res)).toBe('ok');
  });
});

describe('stream', () => {
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 50, cache_read_input_tokens: 400 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hola' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' mundo' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
  ];
  const req: LlmRequest = { task: 'web.chat', model: OPUS46, fallbackModels: [SONNET46], maxTokens: 100, messages: [{ role: 'user', content: 'x' }] };

  test('entrega el texto por partes y devuelve contenido y uso completos', async () => {
    const records: LlmUsageRecord[] = [];
    const fake = fakeStreamClient(() => events);
    const parts: string[] = [];
    const res = await createLlm(fake.client, { onUsage: (r) => records.push(r) }).stream(req, (t) => parts.push(t));
    expect(parts).toEqual(['Hola', ' mundo']);
    expect(res.content).toEqual([{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'Hola mundo' }]);
    expect(res.usage).toMatchObject({ inputNew: 50, cacheRead: 400, output: 7 });
    expect(records).toHaveLength(1);
  });

  test('si el stream no arranca, usa el respaldo', async () => {
    const fake = fakeStreamClient((modelId) => (modelId === OPUS46 ? new Error('throttled') : events));
    const res = await createLlm(fake.client, { onUsage: null, warn: () => {} }).stream(req);
    expect(res.model).toBe(SONNET46);
  });

  test('si falla después de entregar texto, no reintenta', async () => {
    const fake = fakeStreamClient(() => [...events.slice(0, 5), new Error('corte de red')]);
    const parts: string[] = [];
    await expect(createLlm(fake.client, { onUsage: null, warn: () => {} }).stream(req, (t) => parts.push(t))).rejects.toThrow('corte de red');
    expect(parts).toEqual(['Hola']);
    expect(fake.sent).toHaveLength(1);
  });

  test('como generador: cede el texto y retorna la respuesta', async () => {
    const fake = fakeStreamClient(() => events);
    const gen = createLlm(fake.client, { onUsage: null }).streamEvents(req);
    const texts: string[] = [];
    let step = await gen.next();
    while (!step.done) { texts.push(step.value.text); step = await gen.next(); }
    expect(texts.join('')).toBe('Hola mundo');
    expect(step.value.stopReason).toBe('end_turn');
  });
});

describe('uso y costo', () => {
  test('toUsage separa escritura de caché a 5 min y a 1 h', () => {
    expect(toUsage({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 90, cache_creation_input_tokens: 30, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } }))
      .toEqual({ inputNew: 10, cacheWrite5m: 10, cacheWrite1h: 20, cacheRead: 90, output: 3 });
    expect(toUsage({ cache_creation_input_tokens: 30 })).toMatchObject({ cacheWrite5m: 30, cacheWrite1h: 0 });
    expect(toUsage(undefined)).toEqual({ inputNew: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 });
  });

  test('costo con los precios de la factura', () => {
    const M = 1_000_000;
    expect(costOf(OPUS46, { inputNew: M, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: M })).toBeCloseTo(33, 6);
    expect(costOf(OPUS55, { inputNew: M, cacheWrite5m: M, cacheWrite1h: M, cacheRead: M, output: M })).toBeCloseTo(4.4 + 5.5 + 8.8 + 0.22 + 22, 6);
    expect(costOf(HAIKU55, { inputNew: M, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: M })).toBeCloseTo(0.66, 6);
    expect(costOf('us.anthropic.claude-opus-9-9', toUsage({ input_tokens: 5 }))).toBeNull();
  });

  test('parte de la entrada leída de caché', () => {
    expect(cacheReadShare({ inputNew: 100, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 900, output: 50 })).toBeCloseTo(0.9);
    expect(cacheReadShare(toUsage({}))).toBe(0);
  });

  test('UsageLedger suma y corta al pasar el tope', async () => {
    const ledger = new UsageLedger(0.01);
    const fake = fakeClient(() => toolReply({ ok: true }));
    const llm = createLlm(fake.client, { onUsage: (r) => ledger.add(r), warn: () => {} });
    const call = () => llm.structured({ task: 't', model: OPUS46, maxTokens: 10, messages: [{ role: 'user', content: 'x' }], tool: TOOL });
    await call(); // $0.00825
    expect(ledger.snapshot()).toMatchObject({ calls: 1, costUsd: 0.00825 });
    await expect(call()).rejects.toBeInstanceOf(LlmBudgetError);
    expect(fake.sent).toHaveLength(2);
  });
});

describe('caché', () => {
  test('cachedText pone el punto de corte', () => {
    expect(cachedText('reglas')).toEqual({ type: 'text', text: 'reglas', cache_control: { type: 'ephemeral' } });
    expect(cachedText('manual', '1h')).toEqual({ type: 'text', text: 'manual', cache_control: { type: 'ephemeral', ttl: '1h' } });
  });

  test('un prefijo estable no lleva UUID ni marcas de tiempo', () => {
    expect(() => assertStablePrefix('reglas', 'Clasifica la mención. Fecha de corte: enero de 2026.')).not.toThrow();
    expect(() => assertStablePrefix('reglas', 'corrida 3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b')).toThrow(/UUID/);
    expect(() => assertStablePrefix('reglas', 'generado 2026-12-02T10:00:00Z')).toThrow(/marca de tiempo/);
  });

  test('withTurnBreakpoint marca el último bloque sin tocar el original', () => {
    const messages = [{ role: 'user' as const, content: 'a' }, { role: 'assistant' as const, content: 'b' }, { role: 'user' as const, content: 'c' }];
    const out = withTurnBreakpoint(messages);
    expect(out[2].content).toEqual([{ type: 'text', text: 'c', cache_control: { type: 'ephemeral' } }]);
    expect(out[0]).toBe(messages[0]);
    expect(messages[2].content).toBe('c');
  });

  test('el mismo prefijo de ~2,000 tokens cachea en 5.5 y no en Opus 4.6', () => {
    const prefix = 'regla de clasificación '.repeat(280); // ~6,400 caracteres
    expect(prefixIsCacheable(OPUS55, prefix)).toBe(true);
    expect(prefixIsCacheable(OPUS46, prefix)).toBe(false);
  });
});

describe('envolturas de legado sobre la pieza', () => {
  let logged: Array<{ llm_usage: LlmUsageRecord }>;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;
  beforeEach(() => {
    logged = [];
    log = jest.spyOn(console, 'log').mockImplementation((line: string) => { logged.push(JSON.parse(line)); });
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { log.mockRestore(); warn.mockRestore(); });

  test('invokeClaudeWithTool: respaldo Opus → Sonnet por defecto y registro de uso', async () => {
    const fake = fakeClient((modelId) => (modelId === OPUS46 ? new Error('ThrottlingException') : toolReply({ ok: true })));
    const out = await invokeClaudeWithTool<{ ok: boolean }>({ client: fake.client, systemPrompt: 'S', userPrompt: 'U', maxTokens: 100, tool: TOOL, task: 'ai-tasks.prueba' });
    expect(out).toEqual({ ok: true });
    expect(fake.sent.map((s) => s.modelId)).toEqual([OPUS46, SONNET46]);
    expect(logged.map((l) => [l.llm_usage.task, l.llm_usage.model, l.llm_usage.ok])).toEqual([['ai-tasks.prueba', OPUS46, false], ['ai-tasks.prueba', SONNET46, true]]);
    expect(warn.mock.calls[0][0]).toMatch(/^\[llm\]/);
  });

  test('invokeClaude: quita las vallas de código y salta el razonamiento de los 5.x', async () => {
    const fake = fakeClient(() => ({
      stop_reason: 'end_turn', usage: {},
      content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: '```json\n{"a":1}\n```' }],
    }));
    const text = await invokeClaude({ task: 'prueba.tarea', client: fake.client, systemPrompt: 'S', userPrompt: 'U', maxTokens: 100, primaryModel: OPUS55, fallbackModel: null });
    expect(text).toBe('{"a":1}');
    expect(fake.sent[0].body).not.toHaveProperty('temperature');
  });

  test('invokeClaudeStream: cede el texto, manda el historial y reporta el uso', async () => {
    const fake = fakeStreamClient(() => [
      { type: 'message_start', message: { usage: { input_tokens: 40 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Ho' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'la' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    ]);
    const usage: unknown[] = [];
    const parts: string[] = [];
    const history = [{ role: 'user' as const, content: 'a' }, { role: 'assistant' as const, content: 'b' }, { role: 'user' as const, content: 'c' }];
    for await (const t of invokeClaudeStream({ client: fake.client, systemPrompt: 'S', maxTokens: 50, messages: history, temperature: 0.3, onUsage: (u) => usage.push(u), task: 'web.chat' })) parts.push(t);
    expect(parts).toEqual(['Ho', 'la']);
    expect(fake.sent[0].body).toEqual({ anthropic_version: 'bedrock-2023-05-31', max_tokens: 50, system: 'S', messages: history, temperature: 0.3 });
    expect(usage).toEqual([{ inputTokens: 40, outputTokens: 2 }]);
  });

  test('invokeClaudeStream: si se corta a mitad, onUsage reporta lo ya contado', async () => {
    const fake = fakeStreamClient(() => [
      { type: 'message_start', message: { usage: { input_tokens: 40 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Ho' } },
      new Error('corte'),
    ]);
    const usage: unknown[] = [];
    const run = async () => { for await (const _ of invokeClaudeStream({ task: 'prueba.tarea', client: fake.client, systemPrompt: 'S', maxTokens: 50, userPrompt: 'x', onUsage: (u) => usage.push(u) })) { /* consume */ } };
    await expect(run()).rejects.toThrow('corte');
    expect(usage).toEqual([{ inputTokens: 40, outputTokens: 0 }]);
  });

  test('rejectsForcedToolChoice sigue respondiendo, ahora desde la tabla', () => {
    expect(rejectsForcedToolChoice(OPUS55)).toBe(true);
    expect(rejectsForcedToolChoice(OPUS46)).toBe(false);
  });

  test('motor de correos: sin respaldo de modelo y con la tarea por rol', async () => {
    const fake = fakeClient(() => toolReply({ ok: true }));
    const llm = createBedrockComposerLlm(fake.client);
    await llm.invokeTool({ role: 'verifier', model: OPUS55, system: 'S', user: 'U', tool: TOOL, maxTokens: 900, temperature: 0 });
    expect(fake.sent).toHaveLength(1);
    expect(logged[0].llm_usage.task).toBe('composer.verifier');
  });

  test('asesor: RuntimeLLM manda el mismo cuerpo que buildRuntimeBody', async () => {
    const advisorReq: AdvisorRequest = {
      model: SONNET55, effort: 'medium', maxTokens: 800,
      system: [{ type: 'text', text: 'manual', cache_control: { type: 'ephemeral', ttl: '1h' } }],
      messages: [{ role: 'user', content: 'hola' }],
      tools: [{ name: 't', description: 'd', input_schema: { type: 'object', properties: {}, additionalProperties: false }, strict: true }],
    };
    const fake = fakeClient(() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 5, cache_read_input_tokens: 900, output_tokens: 2 } }));
    const res = await new RuntimeLLM(fake.client).create(advisorReq);
    expect(fake.sent[0].body).toEqual(buildRuntimeBody(advisorReq));
    expect(res.usage).toMatchObject({ inputNew: 5, cacheRead: 900, output: 2 });
    expect(logged[0].llm_usage.task).toBe('advisor');
  });
});

describe('AI-01 (cierre): caché del system en las llamadas de un paso', () => {
  test('cacheSystem envía el system como bloque con punto de corte; sin él, como texto', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const fake = fakeClient(() => toolReply({ ok: true }));
      const base = { client: fake.client, task: 'prueba.cache', systemPrompt: 'Reglas.', userPrompt: 'U', maxTokens: 100, tool: TOOL, fallbackModel: null };
      await invokeClaudeWithTool({ ...base, cacheSystem: '1h' });
      await invokeClaudeWithTool(base);
      expect(fake.sent[0].body.system).toEqual([{ type: 'text', text: 'Reglas.', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
      expect(fake.sent[1].body.system).toBe('Reglas.');
    } finally { log.mockRestore(); }
  });

  test('el system de cada rol del motor es estable: sin fechas ni identificadores', () => {
    const P = jest.requireActual('@eco/shared/src/composer/prompts');
    for (const base of [P.COMPOSER_EMAIL_SYSTEM_BASE, P.COMPOSER_WEEKLY_EMAIL_SYSTEM_BASE, P.COMPOSER_WEB_SYSTEM_BASE, P.COMPOSER_QA_SYSTEM]) {
      for (const rules of [P.COMPOSER_TEAM_RULES, P.COMPOSER_TEAM_RULES_EDITORIAL]) {
        expect(() => assertStablePrefix('system del motor', `${base}\n\n${rules}`)).not.toThrow();
      }
    }
  });
});
