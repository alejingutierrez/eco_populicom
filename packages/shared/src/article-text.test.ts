/**
 * Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/article-text.test.ts
 *
 * Estos tests fijan los defectos que la sonda contra URLs reales encontró
 * mientras se construía el extractor, para que no vuelvan:
 *
 *  A1 · "el más largo gana" elegía `paragraphs` sobre `jsonld` en El Nuevo Día
 *       porque los 195 caracteres de ventaja eran "Te invitamos a descargar
 *       cualquiera de estos navegadores". Ahora manda la PRECISIÓN, y un
 *       extractor menos preciso solo gana si dobla al preferido.
 *  A2 · `extractContainer` devolvía 0 en El Nuevo Día: el cierre no-greedy
 *       `[\s\S]*?</[a-z]+>` matcheaba el primer `</div>` ANIDADO. HTML anidado
 *       no es regular — hay que contar profundidad.
 *  A3 · `&middot;` y `&copy;` salían crudas en los bylines de WordPress, y una
 *       entidad sin decodificar dentro del texto envenena el prompt del NLP.
 *  A4 · la cola de nuevapensamientocritico.org traía <p> enteros de URLs de
 *       `sharer.php` con hashes de 200 caracteres: 7,400 caracteres de ruido.
 *  A5 · notiuno.com y elvocero.com responden 302 hacia un CAPTCHA y es el
 *       CAPTCHA el que devuelve 429. Sin mirar la URL final, el fallo se
 *       registraba como "http-error 429" y parecía culpa de nuestra
 *       concurrencia. Un muro de reto NO es reintentable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractArticleText, extractContainer, extractJsonLd, extractParagraphs,
  decodeEntities, isBotChallengeUrl, isRetryableStatus, createDomainLimiter,
  fetchArticleText, bodyMatchesMention, titleFromPageIfWrong, cleanPageTitle,
} from './article-text';

/**
 * Párrafo de prueba con ARRANQUE DISTINTO por bloque. `joinParagraphs`
 * deduplica por los primeros 120 caracteres — los CMS repiten el lead como
 * sumario y como primer párrafo — así que fixtures con el mismo comienzo se
 * colapsan en uno y el test mide otra cosa.
 */
const parrafo = (n: number, extra = '') =>
  `<p>Bloque ${n}: el embalse número ${n} del sistema registró un cambio de nivel durante las últimas veinticuatro horas `
  + `según los datos de la corporación pública correspondientes al bloque ${n}. ${extra}</p>`;

// ── A1 · precisión sobre volumen
test('A1: jsonld gana a paragraphs aunque paragraphs sea algo más largo', () => {
  const cuerpo = 'El embalse Carraízo registró un aumento de 172 centímetros en apenas 24 horas. '.repeat(6);
  const html = `
    <html><head>
      <script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', articleBody: cuerpo })}</script>
    </head><body>
      <p>${cuerpo}</p>
      <p>Te invitamos a descargar cualquiera de estos navegadores para ver nuestras noticias con toda la calidad.</p>
    </body></html>`;
  const { method } = extractArticleText(html);
  assert.equal(method, 'jsonld');
});

test('A1: paragraphs SÍ gana cuando jsonld viene recortado por paywall', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">${JSON.stringify({
        '@type': 'NewsArticle',
        articleBody: 'Primer párrafo del artículo, y aquí se corta el muro de pago dejando solo el arranque visible.',
      })}</script>
    </head><body>
      ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => parrafo(n)).join('')}
    </body></html>`;
  const { method, text } = extractArticleText(html);
  assert.equal(method, 'paragraphs');
  assert.ok(text.length > 1000, `esperaba el cuerpo completo, salieron ${text.length} chars`);
});

// ── A2 · contenedor con anidamiento
test('A2: extractContainer atraviesa divs anidados en vez de cortar en el primer cierre', () => {
  const html = `
    <body>
      <div class="article-body">
        <div class="ad-slot"><span>publicidad</span></div>
        <div class="paragraph-wrapper">
          ${[1, 2, 3].map((n) => parrafo(n)).join('')}
        </div>
      </div>
      <div class="related">${parrafo(99, 'ESTO ES DE LA BARRA LATERAL Y NO DEBE ENTRAR.')}</div>
    </body>`;
  const text = extractContainer(html);
  assert.ok(text.length > 300, `el contenedor devolvió ${text.length} chars (el bug daba 0)`);
  assert.ok(text.includes('Bloque 3:'), 'debe llegar hasta el último párrafo del cuerpo');
  assert.ok(!text.includes('BARRA LATERAL'), 'no debe pasarse del cierre del contenedor');
});

// ── A3 · entidades
test('A3: decodifica las entidades nombradas de los bylines en español', () => {
  assert.equal(decodeEntities('Publicada 2 de septiembre &middot; Actualizado'), 'Publicada 2 de septiembre · Actualizado');
  assert.equal(decodeEntities('Nueva Pensamiento Cr&iacute;tico &copy; 2026'), 'Nueva Pensamiento Crítico © 2026');
  assert.equal(decodeEntities('&ldquo;no hay agua&rdquo;'), '“no hay agua”');
});

test('A3: dentro de UNA pasada, &amp; va al final para no reactivar entidades', () => {
  // El orden importa dentro de cada pasada. Lo que antes quedaba a medias
  // (`&amp;#39;` -> `&#39;`) ahora lo termina la SEGUNDA pasada, que es
  // justamente para lo que se añadió — ver Q1.
  assert.equal(decodeEntities('Ley &amp;#39;seca&amp;#39;'), "Ley 'seca'");
  // Un `&` literal doblemente escapado no debe convertirse en otra cosa.
  assert.equal(decodeEntities('A &amp;amp; B'), 'A & B');
});

// ── A4 · basura que no es prosa
test('A4: descarta párrafos que son URLs de compartir con hashes largos', () => {
  const basura = 'https://www.facebook.com/sharer/sharer.php?u=x&h=AT3FHuil0sanzetE844y5lVikd5hRdGmL9rYylXO6oyFFaNNtkgbU3cldt8Ds95JbxuSAURXstc';
  const html = `<body>${parrafo(1)}<p>${basura}</p><p>${basura} ${basura}</p></body>`;
  const text = extractParagraphs(html);
  assert.ok(text.includes('Bloque 1:'), 'el párrafo real sobrevive');
  assert.ok(!text.includes('sharer.php'), 'las URLs de compartir se van');
});

test('A4: descarta el aviso de cookies y el pie de copyright', () => {
  const html = `<body>
    ${parrafo(1)}
    <p>Al continuar navegando aceptas cookies conforme a nuestra política de privacidad y de cookies vigente.</p>
    <p>Copyright 2026. Todos los derechos reservados por esta publicación y sus filiales comerciales.</p>
  </body>`;
  const text = extractParagraphs(html);
  assert.ok(text.includes('Bloque 1:'));
  assert.ok(!/aceptas cookies/.test(text));
  assert.ok(!/Todos los derechos/.test(text));
});

test('A4: no se come párrafos legítimos que empiezan por "Lee" o "Sigue"', () => {
  const html = `<body><p>Lee Camacho, presidente de la AAA, explicó que el racionamiento continuará hasta que los embalses recuperen su nivel operativo.</p></body>`;
  assert.ok(extractParagraphs(html).includes('Lee Camacho'));
});

// ── A5 · muros anti-bot
test('A5: reconoce el reto de TownNews/BLOX y los de Cloudflare', () => {
  assert.ok(isBotChallengeUrl('https://www.notiuno.com/_services/v1/client_captcha/challenge?request=eyJ0'));
  assert.ok(isBotChallengeUrl('https://x.com/cdn-cgi/l/chk_jschl?x=1'));
  assert.ok(isBotChallengeUrl('https://x.com/captcha/'));
  assert.ok(!isBotChallengeUrl('https://www.elnuevodia.com/noticias/locales/notas/monitoreo-diario/'));
  // Un artículo cuyo slug contenga "challenge" en inglés no es un muro.
  assert.ok(!isBotChallengeUrl('https://sanjuandailystar.com/2026/09/the-water-challenge-explained/'));
});

test('A5: 429, 5xx y 3xx son reintentables; 403 y 404 no', () => {
  assert.ok(isRetryableStatus(429));
  assert.ok(isRetryableStatus(503));
  // Un 3xx que llega al caller es uno que redirect:'follow' NO pudo resolver
  // (sin Location, o en bucle). El WAF de Sucuri throttlea con 307 pelado y
  // las mismas URLs dan 200 minutos después.
  assert.ok(isRetryableStatus(307), '307 de Sucuri es un throttle, no un fallo permanente');
  assert.ok(isRetryableStatus(302));
  // Permanentes: el contenido no está o no nos lo van a dar.
  assert.ok(!isRetryableStatus(403));
  assert.ok(!isRetryableStatus(404));
  assert.ok(!isRetryableStatus(410));
});

// ── limitador por dominio
test('limitador: serializa el mismo host y deja pasar hosts distintos en paralelo', async () => {
  const run = createDomainLimiter(120);
  const orden: string[] = [];
  const marca = (etiqueta: string) => async () => { orden.push(etiqueta); return etiqueta; };

  const t0 = Date.now();
  await Promise.all([
    run('https://a.com/1', marca('a1')),
    run('https://a.com/2', marca('a2')),
    run('https://a.com/3', marca('a3')),
    run('https://b.com/1', marca('b1')),
  ]);
  const elapsed = Date.now() - t0;

  // Tres peticiones al mismo host con 120 ms de separación ⇒ ≥ 240 ms.
  assert.ok(elapsed >= 230, `esperaba ≥230ms de espaciado, fueron ${elapsed}ms`);
  // …pero b.com no espera detrás de la fila de a.com.
  assert.ok(orden.indexOf('b1') < 2, `b.com debió salir temprano, salió en la posición ${orden.indexOf('b1')}`);
  assert.deepEqual(orden.filter((o) => o.startsWith('a')), ['a1', 'a2', 'a3'], 'el mismo host va en orden');
});

test('limitador: un fallo no rompe la fila del host', async () => {
  const run = createDomainLimiter(10);
  const fallo = run('https://a.com/1', async () => { throw new Error('boom'); });
  await assert.rejects(fallo, /boom/);
  assert.equal(await run('https://a.com/2', async () => 'ok'), 'ok');
});

// ── Q1 · entidades: la tabla estaba bien, fallaba la DOBLE codificación
test('Q1: decodifica entidades doblemente codificadas', () => {
  // El CMS sirve `&amp;oacute;`; `&amp;` se decodifica AL FINAL (para no
  // reactivar entidades numéricas), así que el `&oacute;` resultante no se
  // volvía a mirar. 148 filas de la auditoría tenían entidades crudas por esto.
  assert.equal(decodeEntities('Informaci&amp;oacute;n'), 'Información');
  assert.equal(decodeEntities('Ley &amp;#39;seca&amp;#39;'), "Ley 'seca'");
  // `&amp;amp;` es un `&` literal doblemente escapado y debe quedar en `&`.
  assert.equal(decodeEntities('A &amp;amp; B'), 'A & B');
});

test('Q1: &iquest; e &iexcl; son imprescindibles en español', () => {
  assert.equal(decodeEntities('&iquest;qu&eacute; pas&oacute;?'), '¿qué pasó?');
  assert.equal(decodeEntities('&iexcl;alto!'), '¡alto!');
});

test('Q1: una entidad desconocida se deja tal cual, no se borra', () => {
  // Antes devolvía un espacio y perdía información en silencio.
  assert.equal(decodeEntities('valor &desconocida; aquí'), 'valor &desconocida; aquí');
});

// ── Q2 · cromo que se coló en el barrido real
test('Q2: descarta el pie de El Nuevo Día (754 filas lo traían)', () => {
  const html = `<body>${parrafo(1)}
    <p>Te invitamos a descargar cualquiera de estos navegadores para ver nuestras noticias con toda la calidad que mereces.</p>
    <p>Las noticias explicadas de forma sencilla y directa para entender lo más importante del día.</p>
  </body>`;
  const text = extractParagraphs(html);
  assert.ok(text.includes('Bloque 1:'));
  assert.ok(!/navegadores/i.test(text), 'el pie de navegadores no debe entrar');
  assert.ok(!/forma sencilla y directa/i.test(text));
});

test('Q2: descarta el widget de entradas recientes tipo "Posted by"', () => {
  // periodicoeloriental.com devolvía el MISMO texto de 1,530 chars para
  // artículos distintos: era su barra lateral de entradas recientes.
  const html = `<body>${parrafo(1)}
    <p>JUNCOS: Vecinos ayudan a trazar plan de mitigación Posted by Redacción | Sep 2, 2026 | Al Frente | 0 |</p>
  </body>`;
  const text = extractParagraphs(html);
  assert.ok(text.includes('Bloque 1:'));
  assert.ok(!/Posted by/i.test(text));
});

// ── Q3 · el cuerpo extraído tiene que ser el artículo esperado
//
// Los cuerpos de estos fixtures pasan de 800 caracteres a propósito: por
// debajo de ese tamaño `bodyMatchesMention` NO juzga, porque un stub de
// paywall correcto y un artículo equivocado son indistinguibles para el
// solape de tokens. Un fixture corto haría pasar el test por la razón
// equivocada (judged:false).
const relleno = (tema: string) =>
  ` ${tema} La pieza continúa con declaraciones de las partes involucradas, el contexto de los meses previos y las reacciones recogidas durante la jornada.`.repeat(5);
test('Q3: acepta el cuerpo cuando el snippet pertenece al artículo', () => {
  const cuerpo = 'El alcalde del municipio de Aguada, Christian Cortés Feliciano, le solicitó este domingo a la gobernadora Jenniffer González Colón una intervención urgente en la carretera estatal.'
    + relleno('La solicitud del alcalde se suma a otras gestiones municipales.');
  const snippet = '...Cortés Feliciano, le solicitó este domingo a la gobernadora Jenniffer González Colón';
  const r = bodyMatchesMention(cuerpo, { snippet, title: null });
  assert.ok(r.judged && r.matches, `debió aceptar, solape ${r.overlap}`);
});

test('Q3: rechaza el cuerpo cuando el sitio sirvió OTRO artículo', () => {
  // Caso real de laconexionusa.com: URL viva, contenido distinto, sin 404.
  const cuerpo = 'Madrid, 8 ene (EFE).- La operadora española Telefónica ha notificado este jueves al supervisor bursátil su nuevo plan estratégico para los próximos ejercicios.'
    + relleno('El grupo detalló sus previsiones de inversión en redes.');
  const snippet = '...Puerto Rico, Jenniffer González. EFE/ Thais Llora La alcaldesa electa de Miami, Eileen Higgins, tomó posesión';
  const r = bodyMatchesMention(cuerpo, { snippet, title: null });
  assert.ok(r.judged && !r.matches, `debió rechazar, solape ${r.overlap}`);
});

test('Q3: el snippet es una ventana del MEDIO, no el lead — se compara por tokens', () => {
  // Comparar por substring fallaba aunque el texto fuera correcto: el snippet
  // empieza con "..." y stripTags deja espacios donde estaban las etiquetas.
  const cuerpo = 'Primer párrafo introductorio del reportaje. Luego viene el dato central sobre el racionamiento de agua en los embalses. Y un cierre.'
    + relleno('El informe de la corporación pública detalla los niveles por represa.');
  const snippet = '...viene el dato central sobre el racionamiento de agua en los embalses';
  assert.ok(bodyMatchesMention(cuerpo, { snippet, title: null }).matches);
});

test('Q3: un cuerpo demasiado corto para juzgar se acepta sin veredicto', () => {
  // Stub de paywall de El Nuevo Día: correcto, pero sin señal suficiente.
  const stub = 'La Autoridad de Acueductos y Alcantarillados informó en la tarde de este viernes que los problemas con el suplido de agua persisten en el área metro.';
  const r = bodyMatchesMention(stub, { snippet: null, title: 'Avería en infraestructura crítica de la AAA mantiene a zonas del área metro sin servicio' });
  assert.equal(r.judged, false, 'no hay señal para juzgar un cuerpo de 150 chars');
  assert.equal(r.matches, true);
});

test('Q3: sin referencia utilizable no se juzga, y se acepta', () => {
  const r = bodyMatchesMention('cualquier cuerpo de texto'.repeat(50), { snippet: 'a b', title: '' });
  assert.equal(r.judged, false);
  assert.equal(r.matches, true);
});

test('Q3: cae al titular cuando no hay snippet', () => {
  const cuerpo = 'La Autoridad de Acueductos anunció cambios en su equipo ejecutivo tras la renuncia de dos vicepresidentes.'
    + relleno('La agencia informó que la transición será inmediata.');
  const bueno = 'Acueductos anuncia cambios en su equipo ejecutivo tras renuncias';
  const malo = 'Telefónica notifica al supervisor bursátil su nuevo plan estratégico';
  assert.ok(bodyMatchesMention(cuerpo, { snippet: null, title: bueno }).matches);
  const r = bodyMatchesMention(cuerpo, { snippet: null, title: malo });
  assert.ok(r.judged, 'un titular real tiene suficientes palabras para juzgar');
  assert.ok(!r.matches, `debió rechazar, solape ${r.overlap}`);
});

// ── título de OTRA nota (Brandwatch rastrea mal el titular)
const cuerpoShakira = 'Representantes del teatro y las artes circenses en Puerto Rico cuestionaron el auspicio de $2 millones anunciado para el concierto de Shakira. Los artistas afirman que les cuesta conseguir dinero para montar obras.'
  + ' El concierto está pautado para el 5 de febrero de 2027 en el Estadio Hiram Bithorn, en San Juan. La gobernadora Jenniffer González Colón anunció que la Compañía de Turismo de Puerto Rico aportará fondos.'
  + relleno('Los gestores culturales contrastaron la inversión con la falta de apoyo a la creación local.');
const snippetShakira = '...El concierto está pautado para el 5 de febrero de 2027 en el Estadio Hiram Bithorn, en San Juan. La gobernadora Jenniffer González Colón anunció que la Compañía de Turismo';

test('título: corrige el titular de «Nota previa» que entregó Brandwatch (caso real eyboricua.com)', () => {
  const r = titleFromPageIfWrong({
    storedTitle: 'A qué hora empieza el San Juan Bowl y cómo llegar al Bithorn',
    pageTitle: 'Artistas cuestionan los $2 millones para el concierto de Shakira &#8211; Ey Boricua',
    body: cuerpoShakira, snippet: snippetShakira,
  });
  assert.equal(r, 'Artistas cuestionan los $2 millones para el concierto de Shakira');
});

test('título: un titular reeditado por el medio NO se toca', () => {
  const r = titleFromPageIfWrong({
    storedTitle: 'Artistas del teatro cuestionan millones del gobierno para concierto de Shakira',
    pageTitle: 'Artistas cuestionan los $2 millones para el concierto de Shakira',
    body: cuerpoShakira, snippet: snippetShakira,
  });
  assert.equal(r, null);
});

test('título: no confía en el titular de un muro anti-bot o genérico del sitio', () => {
  for (const pageTitle of ['MSN', 'Making sure you&#39;re not a bot!', 'PressReader.com - Digital Newspaper & Magazine Subscriptions']) {
    assert.equal(titleFromPageIfWrong({
      storedTitle: 'A qué hora empieza el San Juan Bowl y cómo llegar al Bithorn',
      pageTitle, body: cuerpoShakira, snippet: snippetShakira,
    }), null, pageTitle);
  }
});

test('título: si el snippet no pertenece al cuerpo, la página no es la mención y no se corrige', () => {
  assert.equal(titleFromPageIfWrong({
    storedTitle: 'A qué hora empieza el San Juan Bowl y cómo llegar al Bithorn',
    pageTitle: 'Artistas cuestionan los $2 millones para el concierto de Shakira',
    body: cuerpoShakira,
    snippet: '...la operadora española Telefónica notificó este jueves al supervisor bursátil su nuevo plan estratégico',
  }), null);
});

test('cleanPageTitle quita el sufijo del sitio y respeta el titular', () => {
  assert.equal(cleanPageTitle('Casi 30,000 empleados se quedarán sin bono de Navidad - NotiCel - La verdad como es - Noticias de Puerto Rico - NOTICEL'),
    'Casi 30,000 empleados se quedarán sin bono de Navidad');
  assert.equal(cleanPageTitle('Puerto Rico vence 99-76 a Panamá y sigue en carrera por el Mundial'),
    'Puerto Rico vence 99-76 a Panamá y sigue en carrera por el Mundial');
  assert.equal(cleanPageTitle('   '), null);
});

// ── garantía de terminación
test('fetchArticleText siempre resuelve, incluso si la red no responde nunca', async () => {
  // Puerto cerrado en una IP no ruteable: el socket queda esperando. Sin la
  // carrera contra el temporizador, esta promesa no resolvía nunca — y una
  // sola url así colgaba la cola entera de su dominio en el barrido.
  const t0 = Date.now();
  const res = await fetchArticleText('http://192.0.2.1:81/nunca-responde', { timeoutMs: 1500 });
  const elapsed = Date.now() - t0;
  assert.equal(res.ok, false);
  assert.ok(res.reason === 'timeout' || res.reason === 'network', `razón inesperada: ${res.reason}`);
  assert.ok(res.retryable, 'un cuelgue de red es reintentable');
  assert.ok(elapsed < 8000, `debió cortar pronto, tardó ${elapsed}ms`);
});

// ── sanidad general
test('un HTML sin cuerpo reconocible devuelve method none', () => {
  assert.equal(extractArticleText('<html><body><div id="root"></div></body></html>').method, 'none');
});

test('extractJsonLd baja por @graph y arrays anidados', () => {
  const cuerpo = 'Cuerpo del artículo con longitud más que suficiente para superar el mínimo exigido. '.repeat(4);
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [{ '@type': 'WebPage' }, { '@type': 'NewsArticle', articleBody: cuerpo }],
  })}</script>`;
  assert.ok(extractJsonLd(html).startsWith('Cuerpo del artículo'));
});

test('extractJsonLd sobrevive a un bloque ld+json roto', () => {
  // JSON-LD con coma colgante: JSON.parse falla y entra el rescate por regex.
  const html = `<script type="application/ld+json">
    {"@type":"NewsArticle","articleBody":"Texto rescatado del bloque roto con longitud suficiente para el test.",}
  </script>`;
  assert.ok(extractJsonLd(html).includes('Texto rescatado'));
});
