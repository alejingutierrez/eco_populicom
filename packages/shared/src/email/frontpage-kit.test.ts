/**
 * Piezas complementarias de «Primera plana» (`frontpage-kit`): texto, flujo,
 * gráficas con tablas, menciones y tabla con columnas ocultables.
 *   node_modules/.bin/tsx --test packages/shared/src/email/frontpage-kit.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDelta } from '../format/metrics-display';
import { FRONT } from './frontpage';
import {
  frontAction,
  frontAgency,
  frontChange,
  frontFlow,
  frontGauge,
  frontInline,
  frontMentionQuote,
  frontMentions,
  frontPairedColumns,
  frontScoreColumns,
  frontSplitStory,
  frontTableM,
  frontUnquote,
} from './frontpage-kit';

test('frontInline: solo pasa el énfasis en línea; lo demás se escapa, sin escapar dos veces', () => {
  assert.equal(frontInline('Hola <strong>mundo</strong> y <em>más</em><br/>fin'), 'Hola <strong>mundo</strong> y <em>más</em><br>fin');
  assert.equal(frontInline('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(frontInline('<strong onclick="x">no</strong>'), '&lt;strong onclick="x"&gt;no</strong>');
  assert.equal(frontInline('A & B, 3 < 4'), 'A &amp; B, 3 &lt; 4');
  // Las entidades que ya vienen escritas se respetan.
  assert.equal(frontInline('A &amp; B &#39;c&#39; &nbsp;'), 'A &amp; B &#39;c&#39; &nbsp;');
  assert.equal(frontInline(null), '');
});

test('frontSplitStory: el <strong> inicial es titular solo si después empieza una oración', () => {
  assert.deepEqual(frontSplitStory('<strong>La agencia publicó el programa</strong> Lo anunció el lunes.'), { title: 'La agencia publicó el programa', body: 'Lo anunció el lunes.' });
  assert.deepEqual(frontSplitStory('<strong>Titular.</strong> «Cita» que abre el texto.'), { title: 'Titular', body: '«Cita» que abre el texto.' });
  // Énfasis sobre el sujeto (texto legacy): no se parte.
  const legacy = '<strong>Incentivos Económicos</strong> pasó de 24 a 67 menciones.';
  assert.deepEqual(frontSplitStory(legacy), { title: null, body: legacy });
  assert.deepEqual(frontSplitStory('Sin énfasis al inicio.'), { title: null, body: 'Sin énfasis al inicio.' });
  // Un titular sin texto debajo sigue siendo titular.
  assert.deepEqual(frontSplitStory('<strong>Solo el titular</strong>'), { title: 'Solo el titular', body: '' });
});

test('frontUnquote: quita las comillas que envuelven todo el texto; las de dentro no', () => {
  assert.equal(frontUnquote('«Ya venía entre comillas»'), 'Ya venía entre comillas');
  assert.equal(frontUnquote('"Con comillas rectas"'), 'Con comillas rectas');
  assert.equal(frontUnquote('La gobernadora respondió «hay que ser feliz»'), 'La gobernadora respondió «hay que ser feliz»');
  assert.equal(frontUnquote('«Una» y «otra»'), '«Una» y «otra»');
  assert.equal(frontUnquote('  sin comillas  '), 'sin comillas');
  assert.equal(frontUnquote(null), '');
});

test('frontChange: flecha o palabras, «nuevo» sin «más», raya sin base, y el gris sin negrita', () => {
  assert.match(frontChange(formatDelta(137, 100, { kind: 'percent', decimals: 0 })), />↑ 37%</);
  assert.match(frontChange(formatDelta(13, 28, { kind: 'absolute', decimals: 0 })), />15 menos</);
  assert.match(frontChange(formatDelta(12, 0, { kind: 'percent', decimals: 0 })), />nuevo</);
  assert.match(frontChange(formatDelta(5, 5, { kind: 'percent', decimals: 0 })), />sin cambio</);
  assert.equal(frontChange(formatDelta(5, null)), `<span style="color:${FRONT.muted};">—</span>`);
  assert.equal(frontChange(null), `<span style="color:${FRONT.muted};">—</span>`);
  assert.match(frontChange(formatDelta(137, 100, { kind: 'percent', decimals: 0 }), FRONT.muted), /font-weight:400;color:#5F6368;/);
  assert.match(frontChange(formatDelta(137, 100, { kind: 'percent', decimals: 0 }), FRONT.negText), /font-weight:700;color:#9B1C12;/);
});

test('frontAgency: respiro fijo a cada lado, para que la franja no pegue sus tres rótulos', () => {
  assert.equal(frontAgency(' DDEC '), '   DDEC   ');
});

test('frontFlow: salta los bloques vacíos y descuenta el aire que el anterior ya trae', () => {
  const tops = (html: string) => Array.from(html.matchAll(/padding:(\d+)px 36px/g), (m) => Number(m[1]));
  const html = frontFlow([
    { html: 'a', gap: 26 },
    null,
    { html: '   ', gap: 99 },
    { html: 'b', gap: 28, tail: 14 },
    false,
    { html: 'c' },
    { html: 'd', gap: 10, tail: 30 },
    { html: 'e', gap: 12 },
  ]);
  // c: 28 por defecto − 14 del anterior; e: nunca negativo.
  assert.deepEqual(tops(html), [26, 28, 14, 10, 0]);
  assert.equal(frontFlow([null, { html: '' }]), '');
});

test('frontPairedColumns: por día, la anterior en gris y esta en tinta, con el total de esta arriba', () => {
  const html = frontPairedColumns([{ label: 'lun 1', cur: 100, prev: 50 }, { label: 'mar 2', cur: 0, prev: 1240 }], { alt: 'Ritmo <diario>' });
  assert.ok(html.includes('role="img" aria-label="Ritmo &lt;diario&gt;"'));
  const bars = Array.from(html.matchAll(/<td height="(\d+)" bgcolor="(#[0-9A-F]{6})"/g), (m) => [Number(m[1]), m[2]]);
  // Escala al mayor valor (1240 → 78 px); un cero es una línea de 1 px en gris claro.
  assert.deepEqual(bars.slice(0, 4), [[3, FRONT.bar], [6, FRONT.ink], [78, FRONT.bar], [1, FRONT.line]]);
  assert.ok(html.includes('>100</div>'));
  assert.ok(html.includes('>lun 1</td>'));
  assert.equal(frontPairedColumns([], { alt: 'x' }), '');
});

test('frontScoreColumns: en rojo los días en o sobre el umbral; cifra solo en esos y en el último', () => {
  const html = frontScoreColumns([{ label: '1 nov', score: 20 }, { label: '2 nov', score: 40 }, { label: '3 nov', score: 61 }, { label: '4 nov', score: 30 }], { threshold: 40, alt: 'Indicador' });
  const bars = Array.from(html.matchAll(/<td height="(\d+)" bgcolor="(#[0-9A-F]{6})"/g), (m) => m[2]);
  assert.deepEqual(bars.slice(0, 4), [FRONT.bar, FRONT.neg, FRONT.neg, FRONT.barStrong]);
  assert.ok(!html.includes('>20%</div>'));
  for (const v of ['40%', '61%', '30%']) assert.ok(html.includes(`>${v}</div>`), v);
  // Fechas: solo la primera y la última.
  assert.ok(html.includes('>1 nov</td>'));
  assert.ok(html.includes('>4 nov</td>'));
  assert.ok(!html.includes('>2 nov</td>'));
  assert.equal(frontScoreColumns([], { threshold: 40, alt: 'x' }), '');
});

test('frontGauge: la marca del umbral queda en su sitio y la última celda absorbe sus 2 px', () => {
  const cells = (fraction: number, thresholdFraction: number) => {
    const html = frontGauge({ fraction, thresholdFraction, scaleStart: '0%', scaleEnd: '100%', thresholdLabel: 'umbral' });
    const row = html.slice(html.indexOf('<tr>'), html.indexOf('</tr>'));
    return Array.from(row.matchAll(/<td(?: width="([^"]+)")?(?: rowspan="2")? (?:height="12" )?bgcolor="(#[0-9A-F]{6})"/g), (m) => `${m[1] ?? 'auto'}:${m[2]}`);
  };
  const W = FRONT.warn, L = FRONT.line, I = FRONT.ink;
  assert.deepEqual(cells(0.47, 0.4), [`40%:${W}`, `2:${I}`, `7%:${W}`, `auto:${L}`]);
  assert.deepEqual(cells(0.31, 0.85), [`31%:${W}`, `54%:${L}`, `2:${I}`, `auto:${L}`]);
  // Extremos: valor en cero, umbral en cero, y los dos al tope.
  assert.deepEqual(cells(0, 0.4), [`40%:${L}`, `2:${I}`, `auto:${L}`]);
  assert.deepEqual(cells(0.5, 0), [`2:${I}`, `50%:${W}`, `auto:${L}`]);
  assert.deepEqual(cells(1, 1), [`auto:${W}`, `2:${I}`]);
  assert.deepEqual(cells(Number.NaN, 2), [`auto:${L}`, `2:${I}`]);
});

test('frontMentions: quién y dónde, interacciones, título, extracto, enlace y miniatura opcional', () => {
  const html = frontMentions([
    { source: 'NotiCel', meta: ['Noticias', null, '2 dic'], tone: 'negative', aside: '1,726 interacciones', title: 'Título', text: 'Texto <x>', url: 'https://example.com/a?b="c"', imageUrl: 'https://example.com/i.jpg' },
    { source: 'Jay Fonseca', text: 'Solo texto' },
  ]);
  assert.ok(html.includes('<strong style="color:#121212;">NotiCel</strong> · Noticias · 2 dic · <span'));
  assert.ok(html.includes('negativo</span>'));
  assert.ok(html.includes('<strong style="color:#121212;">1,726</strong> interacciones'));
  assert.ok(html.includes('>Título</div>'));
  assert.ok(html.includes('Texto &lt;x&gt;'));
  assert.ok(html.includes('href="https://example.com/a?b=&quot;c&quot;"'));
  assert.match(html, /<img src="https:\/\/example\.com\/i\.jpg" alt="" width="72" height="72"/);
  // La segunda fila: sin interacciones, sin enlace y sin miniatura.
  assert.equal((html.match(/<img/g) ?? []).length, 1);
  assert.equal((html.match(/Ver la mención/g) ?? []).length, 1);
  // La última fila no lleva filete.
  assert.equal((html.match(/border-bottom:1px solid #D9D9D9/g) ?? []).length, 1);
  assert.equal(frontMentions([]), '');
});

test('frontMentionQuote: sin imagen es la cita del kit; con imagen, la miniatura va junto al texto', () => {
  const q = { textHtml: '«Cita»', sourceHtml: 'Fuente', url: 'https://example.com/x' };
  const sin = frontMentionQuote(q);
  assert.ok(!sin.includes('<img'));
  assert.ok(sin.includes('Ver la mención original'));
  const con = frontMentionQuote({ ...q, imageUrl: 'https://example.com/i.jpg', linkLabel: 'Abrir' });
  assert.match(con, /<img src="https:\/\/example\.com\/i\.jpg" alt="" width="72" height="72"/);
  assert.ok(con.includes('>Abrir</a>'));
  assert.ok(con.indexOf('«Cita»') < con.indexOf('<img'));
});

test('frontTableM: columnas que se ocultan en el teléfono, cabecera y filas', () => {
  const html = frontTableM(['Tópico', 'Esta', 'Anterior'], [{ labelHtml: 'Uno', cells: ['1', '2'] }, { labelHtml: 'Dos', cells: ['3', '4'], strong: true }], { hideOnMobile: [2] });
  assert.equal((html.match(/class="hide-m"/g) ?? []).length, 3);
  assert.match(html, /<td class="hide-m"[^>]*>Anterior<\/td>/);
  assert.match(html, /<td class="hide-m"[^>]*>2<\/td>/);
  assert.match(html, /font-weight:700;[^>]*>Dos<\/td>/);
  assert.equal(frontTableM(['a'], []), '');
});

test('frontAction: el dominio se oculta en el teléfono para que el botón no se parta', () => {
  const html = frontAction('https://example.com/?a=1&b=2', 'Abrir la semana en el dashboard');
  assert.ok(html.includes('href="https://example.com/?a=1&amp;b=2"'));
  assert.ok(html.includes('>ABRIR LA SEMANA EN EL DASHBOARD</a>'));
  assert.match(html, /<td class="hide-m"[^>]*>citizenecho\.com<\/td>/);
  assert.match(html, /<td bgcolor="#121212"/);
});
