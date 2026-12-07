/**
 * Correo de ALERTA simple en el cromo «Primera plana» (dic 2026): el titular
 * es el hecho y el nombre de la regla pasa a ser un dato. Cubre las tres
 * formas (regla sobre una mención, métrica sobre umbral, pico de volumen) y
 * cómo se degrada cuando falta el resumen. Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/email/render-simple-alert.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSimpleAlertHtml, simpleAlertHeadline, type SimpleAlertRenderData } from './render-simple-alert';

const BASE = {
  agencyName: 'Agencia de Prueba',
  agencyShortName: 'AP',
  detectedAtLabel: '7 dic, 9:42 a.m. AST',
  dashboardUrl: 'https://citizenecho.com/dashboard?agency=ap',
};

const MENTION: NonNullable<SimpleAlertRenderData['mention']> = {
  sourceLabel: 'Radio Isla',
  networkLabel: 'Instagram',
  title: null,
  snippet: 'La licenciada advirtió que el comité pudo incumplir la Ley 29-2009.',
  url: 'https://example.com/p/1',
  publishedAtLabel: '7 dic, 9:38 a.m. AST',
  imageUrl: null,
};

/** Como la arma eco-alerts para una regla de proporción negativa. */
const WHY = 'En las últimas <strong>6 horas</strong>, <strong>9 de 24</strong> menciones fueron negativas (<strong>38%</strong>), sobre el umbral configurado de 30%. Esta es la más reciente.';
const RULE: SimpleAlertRenderData = {
  ...BASE,
  ruleName: 'Negativa de pertinencia alta',
  summary: 'Abogada dice en Radio Isla que el comité de transición pudo incumplir la Ley 29-2009.',
  leadHtml: WHY,
  facts: [
    { label: 'Proporción negativa', value: '38%', tone: 'neg', mono: true },
    { label: 'Umbral configurado', value: '≥ 30%', mono: true },
    { label: 'Ventana', value: '6 h', mono: true },
    { label: 'Sentimiento', value: 'Negativo', tone: 'neg', swatch: true },
    { label: 'Tópicos', value: 'Energía y Agua' },
  ],
  mention: MENTION,
};

/** Como la arma eco-metrics-calculator. */
const METRIC: SimpleAlertRenderData = {
  ...BASE,
  ruleName: 'Crisis sobre el umbral',
  variant: 'metric',
  leadHtml: 'La métrica <strong>Indicador de crisis</strong> alcanzó <strong>47%</strong> en la evaluación diaria del 7 dic, cruzando el umbral configurado (≥ 40%).',
  metric: { key: 'crisis', label: 'Indicador de crisis', valueLabel: '47%', thresholdLabel: '40%', comparator: 'gte' },
  gauge: { valueLabel: '47%', caption: 'Indicador de crisis · umbral ≥ 40%', fraction: 0.47, thresholdFraction: 0.4, scaleStart: '0%', scaleEnd: '100%', thresholdLabel: 'umbral 40%' },
  facts: [
    { label: 'Métrica', value: 'Indicador de crisis' },
    { label: 'Valor actual', value: '47%', tone: 'warn', mono: true },
    { label: 'Umbral configurado', value: '≥ 40%', mono: true },
    { label: 'Día evaluado', value: '7 dic', mono: true },
  ],
};

const h1 = (html: string) => (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) ?? [])[1] ?? '';
const deck = (html: string) => (html.match(/<p class="deck"[^>]*>([\s\S]*?)<\/p>/) ?? [])[1] ?? '';

test('regla sobre una mención: el resumen es el titular y la regla pasa al antetítulo y a los datos', () => {
  const html = renderSimpleAlertHtml(RULE);
  // Sin el punto final.
  assert.equal(h1(html), 'Abogada dice en Radio Isla que el comité de transición pudo incumplir la Ley 29-2009');
  assert.ok(html.includes('>ALERTA · NEGATIVA DE PERTINENCIA ALTA</div>'));
  // La bajada dice por qué saltó la regla.
  assert.equal(deck(html), WHY);
  assert.ok(html.includes('>Regla</td>'));
  assert.ok(html.includes('>Negativa de pertinencia alta</td>'));
  assert.ok(html.includes('LA MENCIÓN QUE DISPARÓ LA ALERTA'));
  assert.ok(html.includes('VER EN EL DASHBOARD'));
  assert.equal(simpleAlertHeadline(RULE), 'Abogada dice en Radio Isla que el comité de transición pudo incumplir la Ley 29-2009');
});

test('si el texto del lambda ES el resumen (regla de palabra clave), no se repite de bajada', () => {
  const html = renderSimpleAlertHtml({ ...RULE, leadHtml: RULE.summary! });
  assert.equal(h1(html), 'Abogada dice en Radio Isla que el comité de transición pudo incumplir la Ley 29-2009');
  assert.equal(deck(html), '');
});

test('resumen de dos oraciones: la primera es el titular, el resto la bajada y el porqué va debajo', () => {
  const summary = 'Abogada dice en Radio Isla que el comité de transición de LUMA pudo incumplir la Ley 29-2009. La licenciada Anibelle Sloan planteó que el comité que nombró la gobernadora es distinto al que establece la ley de alianzas público-privadas.';
  assert.ok(summary.length > 140);
  const html = renderSimpleAlertHtml({ ...RULE, summary });
  assert.equal(h1(html), 'Abogada dice en Radio Isla que el comité de transición de LUMA pudo incumplir la Ley 29-2009');
  assert.equal(deck(html), 'La licenciada Anibelle Sloan planteó que el comité que nombró la gobernadora es distinto al que establece la ley de alianzas público-privadas.');
  assert.ok(html.includes(WHY));
  assert.ok(html.indexOf(WHY) > html.indexOf('class="deck"'));
});

test('resumen largo de una sola oración: el titular vuelve a ser la regla y el resumen va de bajada', () => {
  const summary = 'Usuaria reporta en Facebook que lleva tres semanas sin poder completar en línea la renovación de los beneficios y que en la oficina regional le dijeron que el sistema estaba caído desde el lunes.';
  const data = { ...RULE, summary };
  const html = renderSimpleAlertHtml(data);
  assert.equal(h1(html), 'Negativa de pertinencia alta');
  assert.equal(deck(html), summary);
  assert.ok(html.includes(WHY));
  // La regla ya es el titular: no se repite ni en el antetítulo ni entre los datos.
  assert.ok(html.includes('>ALERTA DE REGLA</div>'));
  assert.ok(!html.includes('>Regla</td>'));
  assert.equal(simpleAlertHeadline(data), 'Negativa de pertinencia alta');
});

test('el corte de la primera oración es conservador: ni iniciales, ni abreviaturas, ni arranques cortos', () => {
  const tail = ' Esto alarga el resumen para que pase de los ciento cuarenta caracteres que caben en un titular del correo de alerta.';
  const headline = (summary: string) => simpleAlertHeadline({ ...RULE, summary });
  // Un tratamiento y una inicial no cierran la oración.
  assert.equal(
    headline(`El Lcdo. Christian W. Torres presentó una demanda contra la agencia por el contrato.${tail}`),
    'El Lcdo. Christian W. Torres presentó una demanda contra la agencia por el contrato',
  );
  // «a.m.» tampoco: sin otro corte seguro, manda la regla.
  assert.equal(headline(`La reunión fue a las 9 a.m. La agencia no dio declaraciones y los alcaldes se retiraron sin responder preguntas de la prensa que esperaba afuera del edificio principal.`), 'Negativa de pertinencia alta');
  // Un arranque de menos de 25 caracteres no es titular; se busca el corte siguiente.
  assert.equal(headline(`Hay críticas. La agencia respondió que el trámite sigue abierto hasta el viernes.${tail}`), 'Hay críticas. La agencia respondió que el trámite sigue abierto hasta el viernes');
  // Una cita que cierra antes del punto.
  assert.equal(headline(`A las críticas, la gobernadora respondió «hay que ser feliz». La convención siguió con su agenda.${tail}`), 'A las críticas, la gobernadora respondió «hay que ser feliz»');
});

test('sin resumen, o con la marca de error del análisis: el titular es la regla y la marca no aparece', () => {
  for (const summary of [null, undefined, '', '   ', 'Error en análisis NLP']) {
    const html = renderSimpleAlertHtml({ ...RULE, summary });
    assert.equal(h1(html), 'Negativa de pertinencia alta');
    assert.equal(deck(html), WHY);
  }
  // Regla de palabra clave con análisis fallido: el lambda pasa la marca también como texto.
  const html = renderSimpleAlertHtml({ ...RULE, summary: 'Error en análisis NLP', leadHtml: 'Error en análisis NLP' });
  assert.equal(h1(html), 'Negativa de pertinencia alta');
  assert.ok(!html.includes('Error en análisis'));
  assert.ok(!html.includes('class="deck"'));
});

test('pico de volumen (sin mención): el hecho es el titular y las cifras van en franja', () => {
  const data: SimpleAlertRenderData = {
    ...BASE,
    ruleName: 'Pico de volumen',
    leadHtml: 'El volumen de menciones de los últimos <strong>60 minutos</strong> alcanzó <strong>124</strong>, superando el umbral configurado de 100.',
    facts: [
      { label: 'Menciones en la ventana', value: '124', tone: 'warn', mono: true },
      { label: 'Umbral configurado', value: '≥ 100', mono: true },
      { label: 'Ventana', value: '60 min', mono: true },
    ],
  };
  const html = renderSimpleAlertHtml(data);
  assert.equal(h1(html), 'El volumen de menciones de los últimos 60 minutos alcanzó 124, superando el umbral configurado de 100');
  assert.ok(!html.includes('class="deck"'));
  assert.ok(!html.includes('LA MENCIÓN QUE DISPARÓ'));
  // La cifra que cruzó, en ámbar y grande; las tres van en la franja, no entre los atributos.
  assert.match(html, /class="fig-v"[^>]*color:#A15C07;[^>]*>124</);
  assert.match(html, /class="fig-v"[^>]*>≥ 100</);
  assert.match(html, /class="fig-v"[^>]*>60 min</);
  assert.ok(!html.includes('>Ventana</td>'));
  assert.ok(html.includes('>Pico de volumen</td>'));
});

test('métrica: titular con la cifra, franja, medidor contra el umbral y atributos', () => {
  const html = renderSimpleAlertHtml(METRIC);
  assert.equal(h1(html), 'El indicador de crisis llegó a 47% y cruzó el umbral de 40%');
  // El texto del lambda dice lo mismo que el titular: no va de bajada.
  assert.ok(!html.includes('class="deck"'));
  assert.ok(!html.includes('La métrica <strong>'));
  assert.ok(html.includes('>ALERTA · CRISIS SOBRE EL UMBRAL</div>'));
  assert.match(html, /class="fig-v"[^>]*color:#A15C07;[^>]*>47%</);
  assert.match(html, /class="fig-v"[^>]*>≥ 40%</);
  assert.match(html, /class="fig-v"[^>]*>7 dic</);
  // Medidor: lleno hasta el 47 %, con la marca de tinta en el 40 %.
  assert.ok(html.includes('role="img" aria-label="Indicador de crisis · umbral ≥ 40%: 47% en una escala de 0% a 100%; umbral 40%"'));
  assert.match(html, /<td width="40%" height="12" bgcolor="#A15C07"[^>]*>&nbsp;<\/td><td width="2" rowspan="2" bgcolor="#121212"[^>]*>&nbsp;<\/td><td width="7%" height="12" bgcolor="#A15C07"[^>]*>&nbsp;<\/td><td height="12" bgcolor="#D9D9D9"/);
  assert.ok(html.includes('umbral 40%</strong>'));
  assert.ok(html.includes('>Indicador de crisis</td>'));
  assert.ok(html.includes('>Crisis sobre el umbral</td>'));
});

test('métrica sin el campo `metric`: se lee de facts, con los rótulos legacy en inglés pasados a español', () => {
  const legacy: SimpleAlertRenderData = {
    ...METRIC,
    metric: undefined,
    leadHtml: 'La métrica <strong>Crisis Score</strong> alcanzó <strong>47%</strong>…',
    facts: [{ label: 'Métrica', value: 'Crisis Score' }, ...METRIC.facts.slice(1)],
  };
  const html = renderSimpleAlertHtml(legacy);
  assert.equal(h1(html), 'El indicador de crisis llegó a 47% y cruzó el umbral de 40%');
  assert.ok(html.includes('>Indicador de crisis</td>'));
  assert.ok(!html.includes('Crisis Score'));
  // Una métrica que no se reconoce se nombra tal cual.
  const rara = renderSimpleAlertHtml({ ...legacy, facts: [{ label: 'Métrica', value: 'Alcance diario' }, ...METRIC.facts.slice(1)] });
  assert.equal(h1(rara), 'La métrica Alcance diario llegó a 47% y cruzó el umbral de 40%');
  // Sin datos del cruce: el titular es la regla y el texto del lambda va de bajada.
  const vacia = renderSimpleAlertHtml({ ...legacy, gauge: null, facts: [] });
  assert.equal(h1(vacia), 'Crisis sobre el umbral');
  assert.ok(vacia.includes('class="deck"'));
});

test('métrica que baja a su umbral, que lo toca justo y envío forzado que no cruza', () => {
  const bhi = { ...METRIC, metric: { key: 'bhi', valueLabel: '4.2 / 10', thresholdLabel: '5.1 / 10', comparator: 'lte' as const } };
  // Espacios duros dentro de la cifra: no se parte entre dos líneas del titular.
  assert.equal(simpleAlertHeadline(bhi), 'La salud de marca bajó a 4.2 / 10 y cruzó el umbral de 5.1 / 10');
  assert.equal(simpleAlertHeadline({ ...METRIC, metric: { key: 'polarization', valueLabel: '50%', thresholdLabel: '50%' } }), 'La polarización llegó al umbral de 50%');
  // Un envío de prueba forzado no afirma un cruce que no ocurrió.
  assert.equal(simpleAlertHeadline({ ...METRIC, metric: { key: 'crisis', valueLabel: '31%', thresholdLabel: '40%', comparator: 'gte' } }), 'El indicador de crisis está en 31%, bajo el umbral de 40%');
  assert.equal(simpleAlertHeadline({ ...bhi, metric: { ...bhi.metric, valueLabel: '6.3 / 10' } }), 'La salud de marca está en 6.3 / 10, sobre el umbral de 5.1 / 10');
});

test('métrica sin escala: sin medidor; el umbral muy a la derecha termina su rótulo en la marca', () => {
  const sinEscala = renderSimpleAlertHtml({
    ...METRIC,
    gauge: null,
    metric: { key: 'engagement_velocity', valueLabel: '+2.7', thresholdLabel: '+2.5' },
    facts: [...METRIC.facts.slice(0, 3), { label: 'Referencia de la escala', value: '0 = nivel usual' }, METRIC.facts[3]],
  });
  assert.equal(h1(sinEscala), 'La velocidad de interacción llegó a +2.7 y cruzó el umbral de +2.5');
  assert.ok(!sinEscala.includes('role="img"'));
  assert.ok(sinEscala.includes('0 = nivel usual'));

  const derecha = renderSimpleAlertHtml({ ...METRIC, gauge: { ...METRIC.gauge!, fraction: 0.31, thresholdFraction: 0.85, thresholdLabel: 'umbral 85%' } });
  // Lleno hasta 31, vacío hasta 85, la marca y el resto.
  assert.match(derecha, /<td width="31%" height="12" bgcolor="#A15C07"[^>]*>&nbsp;<\/td><td width="54%" height="12" bgcolor="#D9D9D9"[^>]*>&nbsp;<\/td><td width="2" rowspan="2"/);
  assert.match(derecha, /<td valign="top" width="85%"/);
});

test('la mención: cita entre comillas, fuente · red · fecha, enlace y miniatura opcional', () => {
  const html = renderSimpleAlertHtml(RULE);
  assert.ok(html.includes('«La licenciada advirtió que el comité pudo incumplir la Ley 29-2009.»'));
  assert.ok(html.includes('<strong style="color:#121212;">Radio Isla</strong> · Instagram · 7 dic, 9:38 a.m. AST'));
  assert.match(html, /<a href="https:\/\/example\.com\/p\/1"[^>]*>Ver la mención original<\/a>/);
  assert.ok(!html.includes('<img'));

  const conFoto = renderSimpleAlertHtml({ ...RULE, mention: { ...MENTION, imageUrl: 'https://example.com/i.jpg' } });
  // Miniatura de 72 px, nunca a ancho completo.
  assert.match(conFoto, /<img src="https:\/\/example\.com\/i\.jpg" alt="" width="72" height="72"/);

  // El título de una nota va sobre la cita; si solo repite el arranque del texto, se omite.
  const nota = renderSimpleAlertHtml({ ...RULE, mention: { ...MENTION, sourceLabel: 'elnuevodia.com', networkLabel: 'Noticias', title: 'Familia extiende el plazo' } });
  assert.ok(nota.includes('<strong style="color:#121212;">Familia extiende el plazo</strong><br>«La licenciada'));
  const repetido = renderSimpleAlertHtml({ ...RULE, mention: { ...MENTION, title: 'La licenciada advirtió que el comité…' } });
  assert.ok(!repetido.includes('<br>«'));
  // La red no se repite si ya está en el nombre de la fuente; el texto ya entrecomillado no se entrecomilla dos veces.
  const fb = renderSimpleAlertHtml({ ...RULE, mention: { ...MENTION, sourceLabel: 'facebook.com', networkLabel: 'Facebook', snippet: '«Ya venía con comillas»' } });
  assert.ok(fb.includes('<strong style="color:#121212;">facebook.com</strong> · 7 dic, 9:38 a.m. AST'));
  assert.ok(fb.includes('«Ya venía con comillas»'));
  assert.ok(!fb.includes('««'));
});

test('atributos: el sentimiento con su cuadro de color y el valor que cruzó, en su tono', () => {
  const html = renderSimpleAlertHtml(RULE);
  // Con una mención, las cifras de la regla son atributos (no hay franja).
  assert.ok(!html.includes('class="fig-v"'));
  assert.ok(html.includes('<span style="color:#9B1C12;">38%</span>'));
  assert.match(html, /background:#B42318;[^>]*>&nbsp;<\/span>Negativo/);
  assert.ok(html.includes('>Energía y Agua</td>'));
  // `color` es legado del cromo viejo: se lee como tono negativo.
  const legacy = renderSimpleAlertHtml({ ...RULE, facts: [{ label: 'Dato', value: 'X', color: '#C0392B' }] });
  assert.ok(legacy.includes('<span style="color:#9B1C12;">X</span>'));
});

test('franja de edición en ámbar, marca y título del documento', () => {
  const html = renderSimpleAlertHtml(RULE);
  assert.ok(html.includes('<title>Radar by Citizen Echo · Alerta · AP · Negativa de pertinencia alta</title>'));
  assert.match(html, /border-bottom:3px solid #A15C07;[^>]*color:#8A4E06;[^>]*>ALERTA<\/td>/);
  assert.ok(html.includes('AGENCIA DE PRUEBA'));
  assert.ok(html.includes('>7 DIC, 9:42 A.M. AST</td>'));
  assert.ok(html.includes('Radar by Citizen Echo · Alerta.'));
  assert.ok(!/\bECO\b/.test(html));
});

test('vista previa del inbox: el hecho y cuándo se detectó', () => {
  const pre = (html: string) => (html.match(/opacity:0;">\s*([\s\S]*?)\s*<\/div>/) ?? [])[1];
  assert.equal(pre(renderSimpleAlertHtml(RULE)), 'Abogada dice en Radio Isla que el comité de transición pudo incumplir la Ley 29-2009 — detectada 7 dic, 9:42 a.m. AST');
  assert.equal(pre(renderSimpleAlertHtml(METRIC)), 'El indicador de crisis llegó a 47% y cruzó el umbral de 40% — detectada 7 dic, 9:42 a.m. AST');
  // Sin hecho: el texto del lambda, en plano.
  assert.equal(pre(renderSimpleAlertHtml({ ...RULE, summary: null })), 'En las últimas 6 horas, 9 de 24 menciones fueron negativas (38%), sobre el umbral configurado de 30%. Esta es la más reciente. — detectada 7 dic, 9:42 a.m. AST');
});

test('lo que viene de fuera se sanea: solo pasa el énfasis en línea', () => {
  const html = renderSimpleAlertHtml({
    ...RULE,
    agencyName: 'Agencia <b>X</b>',
    ruleName: 'Regla <i>1</i> & 2',
    summary: 'Resumen con <script>alert(1)</script> y <strong>énfasis</strong> & más.',
    leadHtml: 'Texto con <strong>negrita</strong>, <a href="x">enlace</a> y <img src=x onerror=y> & fin.',
    facts: [{ label: 'Dato <x>', value: 'Valor <y> & z' }],
    mention: { ...MENTION, sourceLabel: 'Fuente <s>', snippet: 'Cita <t> & "u"', url: 'https://example.com/?a="1"&b=2' },
  });
  assert.equal(h1(html), 'Resumen con alert(1) y énfasis &amp; más');
  assert.equal(deck(html), 'Texto con <strong>negrita</strong>, &lt;a href="x"&gt;enlace&lt;/a&gt; y &lt;img src=x onerror=y&gt; &amp; fin.');
  assert.ok(html.includes('AGENCIA &lt;B&gt;X&lt;/B&gt;'));
  assert.ok(html.includes('ALERTA · REGLA &lt;I&gt;1&lt;/I&gt; &amp; 2'));
  assert.ok(html.includes('Dato &lt;x&gt;'));
  assert.ok(html.includes('Valor &lt;y&gt; &amp; z'));
  assert.ok(html.includes('Fuente &lt;s&gt;'));
  assert.ok(html.includes('«Cita &lt;t&gt; &amp; &quot;u&quot;»'));
  assert.ok(html.includes('href="https://example.com/?a=&quot;1&quot;&amp;b=2"'));
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<a href="x"'));
});

test('sin dashboardUrl no hay acción; sin datos ni mención, el correo sigue en pie', () => {
  const html = renderSimpleAlertHtml({ ...BASE, dashboardUrl: null, ruleName: 'Regla sola', leadHtml: '', facts: [] });
  assert.equal(h1(html), 'Regla sola');
  assert.ok(!html.includes('VER EN EL DASHBOARD'));
  assert.ok(!html.includes('class="deck"'));
  assert.ok(html.includes('Radar by Citizen Echo · Alerta.'));
});

test('robustez de correo: sin flex ni grid ni position, sin text-transform, y celdas de color con bgcolor', () => {
  for (const html of [renderSimpleAlertHtml({ ...RULE, mention: { ...MENTION, imageUrl: 'https://example.com/i.jpg' } }), renderSimpleAlertHtml(METRIC)]) {
    const body = html.slice(html.indexOf('<body'));
    for (const banned of ['display:flex', 'display:grid', 'position:absolute', 'position:relative', 'text-transform']) {
      assert.ok(!body.includes(banned), `no debe usar ${banned}`);
    }
    for (const td of body.match(/<td[^>]*background-color:#[0-9A-Fa-f]{6}[^>]*>/g) ?? []) assert.match(td, /bgcolor="#[0-9A-Fa-f]{6}"/);
    for (const img of body.match(/<img[^>]*>/g) ?? []) {
      assert.match(img, / width="\d+"/);
      assert.match(img, / alt="[^"]*"/);
    }
  }
});
