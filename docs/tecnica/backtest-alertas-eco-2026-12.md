# Backtest del aviso de crisis por agencia · ECO · diciembre de 2026

Paquete A del spec de pendientes (`docs/tecnica/spec-pendientes-2026-12-08.md`): A1 (backtest), A2 (etiquetado) y el cálculo de A3 (umbral sugerido). Solo ECO. Corrido el 8-dic-2026 contra producción, en solo lectura.

- Script: `scripts/backtest-alertas.ts` (lee por `eco-migration` `custom-query`; no escribe, no llama a Brandwatch, no invoca otros lambdas).
- Etiquetas: `docs/tecnica/backtest-alertas-eco-2026-12-etiquetas.json` (72 días, puestas por el agente; **falta la revisión de Alejandro**).
- Ventana: 150 días cerrados, del 11-jul al 7-dic-2026. DF empieza el 15-jul (inicio de su cobertura medido sobre los snapshots) y AAA termina el 22-oct (pausa).

## 1. Conclusión

1. **La regla propuesta, `max(0.40, p90)` con tope 0.55, da un resultado peor que 0.40 en las dos agencias donde cambia algo.** No se recomienda aplicarla.
   - DF: sugiere 0.55. Quita 14 días de aviso, pero 7 de ellos eran avisos merecidos (los 39 menores sin paradero, la muerte de un niño en un hogar, la declaración ante el FBI, la votación del Senado para exigir la destitución). No quita ningún aviso inmerecido, porque a 0.40 no hay ninguno.
   - Gobernadora: sugiere 0.46. Quita 2 días y los 2 eran merecidos (20-jul y 25-oct). El único día inmerecido (4-nov, 0.525) sigue avisando.
   - DDEC y AAA: su p90 es 0.232 y 0.260, así que la regla deja 0.40. No cambia nada.
2. **Por qué falla.** El p90 del valor diario mide cuánta crisis hubo en la ventana, no el nivel de reposo de la cuenta. DF estuvo 31 de 146 días sobre 0.40 por una crisis real y larga; su p90 (0.618) es la crisis. La regla sube el umbral justo a la cuenta que más avisos necesitó.
3. **A 0.40 casi no sobran avisos; lo que sobra es repetición.** De los 60 días que avisan a 0.40 en las cuatro agencias: 31 merecían aviso, 25 eran el mismo asunto del día anterior, 2 no lo merecían y 2 son dudosos. Subir el umbral no separa repetición de noticia: quita las dos por igual.
4. **Propuesta alternativa.**
   - Mantener `crisis_min` en 0.40 en las cuatro agencias.
   - Atacar la repetición donde está: alargar la espera del **reaviso** dentro de un episodio abierto, de 12 h a 48 o 72 h, sin tocar el primer aviso. En DF, a 0.40, los avisos bajan de 31 a 20 (48 h) o a 14 (72 h), y 12 u 11 de los 13 días merecidos conservan un aviso ese mismo día; los demás caen dentro de un episodio ya avisado.
   - Revisar `severity_min` 0.50 antes que `crisis_min`: calló 7 días con valor de 0.40 o más, entre ellos el pico de Gobernadora (21-jul, 0.713, 222 menciones) y el día en que un juez citó al presidente de la AAA (7-ago, 0.732). Además cierra el episodio en mitad del asunto (sección 5).
   - Si aun así se quiere un número por cuenta, que el percentil se calcule solo sobre días fuera de episodio. Medido sobre los días que no avisan a 0.40, el p90 es 0.196 en DDEC, 0.202 en AAA, 0.293 en Gobernadora y 0.300 en DF: el piso de 0.40 seguiría mandando en las cuatro.
5. **Los dos falsos positivos no se arreglan con el umbral.** DDEC 1-sep (0.650: una columna extranjera replicada en 7 sitios, 27 menciones) y DDEC 18-nov (0.912, el valor más alto de la agencia: 42 comentarios bajo un anuncio propio, cero prensa). Avisan con cualquier umbral hasta 0.60. Piden otra guarda (por ejemplo, prensa mínima o voces distintas), que no se midió aquí.

## 2. Cómo se midió y qué límites tiene

- **Regla simulada.** La de `evaluateCrisisAlerts` (`infra/lambda/metrics-calculator/index.ts`): un día avisa si `crisis_risk_score >= crisis_min` y `crisis_severity >= severity_min`. `severity_min` (0.50) y la espera (12 h) se leen de la regla de cada agencia. Los episodios usan `decideCrisisEpisode` de `packages/shared/src/crisis/episode.ts`, importada tal cual.
- **Resolución diaria.** El evaluador real corre cada 5 minutos sobre el día en curso. Aquí solo existe el valor final de cada día. Con 12 h de espera caben hasta 2 avisos por día sobre el umbral; las tablas cuentan días (1 aviso por día como mínimo).
- **Una sola fórmula en los valores, tres en los avisos reales.** Los snapshots guardados están recalculados con la fórmula vigente (V5.3, desplegada el 30-oct). Los avisos reales anteriores se decidieron con V4 (hasta el 8-oct) o V5–V5.2. Se listan, pero real contra simulado solo se compara desde el 30-oct.
- **Los episodios reales casi no existen todavía.** `crisis_episodes` tiene 1 fila (Gobernadora, abierto el 27-nov, cerrado y notificado el 28). Los reavisos de DF de noviembre salieron como avisos sueltos.
- **Universo de las menciones leídas para etiquetar.** El del snapshot: sin duplicados, pertinencia distinta de «baja», día de Puerto Rico. Por día: hasta 40 negativas (prensa primero, luego por interacciones) y las 10 más compartidas, con título, medio y resumen NLP.

## 3. Valor diario del índice por agencia

| Agencia | Ventana | Días | p50 | p75 | p90 | p95 | Máx. | Menciones/día (p50) | Negativas/día (p50 · p95) |
|---|---|---|---|---|---|---|---|---|---|
| DDEC | 2026-07-11 → 2026-12-07 | 150 | 0.023 | 0.094 | 0.232 | 0.415 | 0.912 | 16 | 2 · 12 |
| Departamento de la Familia (DF) | 2026-07-15 → 2026-12-07 | 146 | 0.099 | 0.359 | 0.618 | 0.829 | 1 | 33 | 8.5 · 153 |
| Gobernadora | 2026-07-11 → 2026-12-07 | 150 | 0.081 | 0.241 | 0.462 | 0.694 | 0.88 | 80.5 | 15 · 47 |
| AAA (en pausa desde el 22-oct) | 2026-07-11 → 2026-10-22 | 104 | 0.077 | 0.125 | 0.26 | 0.662 | 0.962 | 25.5 | 8.5 · 51 |


Reglas vigentes: `crisis_min` 0.40, `severity_min` 0.50, espera 12 h en las cuatro. Activas en DDEC, DF y Gobernadora; la de AAA está inactiva desde el 22-oct.

### Días sobre el umbral, episodios y racha más larga, por umbral

Cada celda: días que avisan · episodios (tramos de días seguidos) · días seguidos de la racha más larga.

| Agencia | 0.30 | 0.35 | 0.40 | 0.45 | 0.50 | 0.55 | 0.60 |
|---|---|---|---|---|---|---|---|
| DDEC | 8 días · 7 ep. · racha 2 | 8 días · 7 ep. · racha 2 | 7 días · 7 ep. · racha 1 | 6 días · 6 ep. · racha 1 | 5 días · 5 ep. · racha 1 | 4 días · 4 ep. · racha 1 | 4 días · 4 ep. · racha 1 |
| Departamento de la Familia (DF) | 41 días · 10 ep. · racha 10 | 35 días · 10 ep. · racha 6 | 31 días · 10 ep. · racha 6 | 24 días · 9 ep. · racha 5 | 21 días · 9 ep. · racha 5 | 17 días · 6 ep. · racha 5 | 15 días · 6 ep. · racha 5 |
| Gobernadora | 19 días · 11 ep. · racha 3 | 17 días · 10 ep. · racha 3 | 15 días · 9 ep. · racha 3 | 14 días · 8 ep. · racha 3 | 13 días · 7 ep. · racha 3 | 8 días · 7 ep. · racha 2 | 8 días · 7 ep. · racha 2 |
| AAA (en pausa desde el 22-oct) | 8 días · 4 ep. · racha 4 | 8 días · 4 ep. · racha 4 | 7 días · 3 ep. · racha 4 | 7 días · 3 ep. · racha 4 | 6 días · 2 ep. · racha 4 | 5 días · 2 ep. · racha 4 | 5 días · 2 ep. · racha 4 |


### Lo que de verdad se envió

| Agencia | Avisos reales en la ventana | Días detonantes | De ellos, con la fórmula vigente (desde 30-oct) | Simulado a 0.40 desde 30-oct | Episodios reales |
|---|---|---|---|---|---|
| DDEC | 4 | 4 | 2 avisos en 2 días | 2 días | 0 |
| Departamento de la Familia (DF) | 8 | 8 | 6 avisos en 6 días | 8 días | 0 |
| Gobernadora | 14 | 12 | 6 avisos en 6 días | 6 días | 1 |
| AAA (en pausa desde el 22-oct) | 9 | 7 | 0 avisos en 0 días | 0 días | 0 |


- Desde el 30-oct (misma fórmula) lo simulado a 0.40 coincide día por día con lo enviado: 14 días de 14. La única diferencia son 2 días de DF (31-oct y 1-nov) que cerraron sobre el umbral con menciones tardías y no avisaron; es el caso que dio origen a `shouldAlertForClosedDay`.
- Esos 14 avisos reales, por etiqueta: 8 merecían, 4 eran repetición (los cuatro de DF), 1 no merecía (Gobernadora 4-nov) y 1 es dudoso (DDEC 18-nov).
- **Los 14 salieron con el índice entre 0.400 y 0.421**, en el momento de cruzar, y el día cerró mucho más arriba (DDEC 0.402 → 0.868; DF 0.402 → 0.929; Gobernadora 0.409 → 0.810). El aviso llega al principio del día malo, no al final.
- Avisos reales con fórmula anterior que hoy no cruzarían: DDEC 14-jul (hoy 0.231), Gobernadora 10-sep (0.294), AAA 8-ago (0.125) y AAA 7-ago (0.732, pero severidad 0.464).

## 4. Umbral sugerido contra las etiquetas

«Días que avisan» repartidos por etiqueta. «Merecidos sin aviso»: días etiquetados como merecidos que ese umbral no dispara (incluye los que tampoco disparan a 0.40). Las dos últimas columnas ensayan una espera más larga solo para el reaviso; entre paréntesis, cuántos avisos caen en un día merecido.

**DDEC** · sugerido 0.40

| Umbral | Días que avisan | Merecía | Repetición | No merecía | Dudoso | Merecidos sin aviso | Avisos con reaviso a 48 h | A 72 h |
|---|---|---|---|---|---|---|---|---|
| 0.40 (actual) (sugerido) | 7 | 5 | 0 | 1 | 1 | 2 | 7 (5 en día merecido) | 7 (5) |
| 0.45 | 6 | 4 | 0 | 1 | 1 | 3 | 6 (4 en día merecido) | 6 (4) |
| 0.50 | 5 | 3 | 0 | 1 | 1 | 4 | 5 (3 en día merecido) | 5 (3) |
| 0.55 | 4 | 2 | 0 | 1 | 1 | 5 | 4 (2 en día merecido) | 4 (2) |
| 0.60 | 4 | 2 | 0 | 1 | 1 | 5 | 4 (2 en día merecido) | 4 (2) |

**Departamento de la Familia (DF)** · sugerido 0.55

| Umbral | Días que avisan | Merecía | Repetición | No merecía | Dudoso | Merecidos sin aviso | Avisos con reaviso a 48 h | A 72 h |
|---|---|---|---|---|---|---|---|---|
| 0.40 (actual) | 31 | 13 | 18 | 0 | 0 | 0 | 20 (12 en día merecido) | 14 (11) |
| 0.45 | 24 | 9 | 15 | 0 | 0 | 4 | 16 (9 en día merecido) | 12 (8) |
| 0.50 | 21 | 9 | 12 | 0 | 0 | 4 | 15 (9 en día merecido) | 11 (8) |
| 0.55 (sugerido) | 17 | 6 | 11 | 0 | 0 | 7 | 11 (6 en día merecido) | 8 (5) |
| 0.60 | 15 | 5 | 10 | 0 | 0 | 8 | 10 (5 en día merecido) | 8 (5) |

**Gobernadora** · sugerido 0.46

| Umbral | Días que avisan | Merecía | Repetición | No merecía | Dudoso | Merecidos sin aviso | Avisos con reaviso a 48 h | A 72 h |
|---|---|---|---|---|---|---|---|---|
| 0.40 (actual) | 15 | 11 | 3 | 1 | 0 | 1 | 12 (10 en día merecido) | 10 (10) |
| 0.45 | 14 | 10 | 3 | 1 | 0 | 2 | 11 (9 en día merecido) | 9 (9) |
| 0.46 (sugerido) | 13 | 9 | 3 | 1 | 0 | 3 | 10 (8 en día merecido) | 8 (8) |
| 0.50 | 13 | 9 | 3 | 1 | 0 | 3 | 10 (8 en día merecido) | 8 (8) |
| 0.55 | 8 | 6 | 2 | 0 | 0 | 6 | 7 (6 en día merecido) | 7 (6) |
| 0.60 | 8 | 6 | 2 | 0 | 0 | 6 | 7 (6 en día merecido) | 7 (6) |

**AAA (en pausa desde el 22-oct)** · sugerido 0.40

| Umbral | Días que avisan | Merecía | Repetición | No merecía | Dudoso | Merecidos sin aviso | Avisos con reaviso a 48 h | A 72 h |
|---|---|---|---|---|---|---|---|---|
| 0.40 (actual) (sugerido) | 7 | 2 | 4 | 0 | 1 | 1 | 4 (2 en día merecido) | 4 (2) |
| 0.45 | 7 | 2 | 4 | 0 | 1 | 1 | 4 (2 en día merecido) | 4 (2) |
| 0.50 | 6 | 2 | 4 | 0 | 0 | 1 | 3 (2 en día merecido) | 3 (2) |
| 0.55 | 5 | 2 | 3 | 0 | 0 | 1 | 3 (2 en día merecido) | 3 (2) |
| 0.60 | 5 | 2 | 3 | 0 | 0 | 1 | 3 (2 en día merecido) | 3 (2) |


Lectura:

- **DDEC.** 0.40 se queda. De 7 días, 5 merecidos. Subir a 0.45 ya pierde uno (18-ago). Los 2 merecidos que no avisan a 0.40 no los recupera ningún umbral razonable: 14-jul (0.231) y 19-nov (0.265).
- **DF.** A 0.40: 31 días, 13 merecidos y 18 repeticiones, 0 inmerecidos. A 0.55: 17 días, 6 merecidos, 11 repeticiones; se pierden 7 merecidos. Peor.
- **Gobernadora.** A 0.40: 15 días, 11 merecidos, 3 repeticiones, 1 inmerecido. A 0.46: 13 días, 9 merecidos; se pierden 2 y el inmerecido sigue. Peor.
- **AAA.** Sin cambio (0.40). Sus 7 días son dos crisis reales (agua, 3 a 6-ago; paro de la UIA, 11 y 12-ago) más una nota policial dudosa.

## 5. Días que parecían crisis y no avisaron

Negativas en el p95 de la agencia o más, sin aviso real ni simulado a 0.40, y los días con índice de 0.40 o más que la severidad mínima calló.

| Agencia | Día | Valor | Sev. | Menc. · Neg. | Merecía | Por qué no avisó |
|---|---|---|---|---|---|---|
| Gobernadora | 21-jul | 0.713 | 0.426 | 222 · 55 | Repetición del 20, pero es el pico | Severidad bajo 0.50: el volumen neutral diluye las negativas. El episodio abierto el 20 se cerraría el 22 a las 8 a.m. |
| Gobernadora | 22-jul | 0.440 | 0.256 | 156 · 30 | Sin etiquetar | Severidad bajo 0.50 |
| Gobernadora | 3-nov | 0.253 | 0.213 | 217 · 54 | Sí (regla 2: Tribunal Supremo) | 25 % de negativas en un día de mucho volumen neutral |
| Gobernadora | 17-nov | 0.565 | 0.426 | 165 · 59 | Repetición del 16 | Severidad bajo 0.50 |
| Gobernadora | 19-nov | 0.081 | 0.162 | 238 · 54 | Dudoso | 23 % de negativas, bajo lo usual |
| DDEC | 14-jul | 0.231 | 0.603 | 34 · 16 | Sí (regla 2) | Velocidad 0 y poco volumen. Con la fórmula anterior sí avisó |
| DDEC | 27 y 28-oct | 0.027 · 0.220 | 0.055 · 0.123 | 156 · 12 y 167 · 20 | No | Bien callados: comentarios bajo una publicación propia |
| DDEC | 4-nov | 0.447 | 0.353 | 81 · 18 | No | Bien callado por la severidad |
| DDEC | 19-nov | 0.265 | 0.504 | 41 · 12 | Sí (regla 2: Junta de Control Fiscal) | Poco volumen; un solo medio |
| DF | 20-ago | 0.445 | 0.445 | 50 · 18 | Sin etiquetar | Severidad bajo 0.50 |
| DF | 3-sep | 0.675 | 0.381 | 90 · 27 | Sin etiquetar (entre dos días merecidos, 2 y 4-sep) | Severidad bajo 0.50 |
| AAA | 7-ago | 0.732 | 0.464 | 154 · 67 | Sí (regla 2: tribunal) | Severidad bajo 0.50, en plena crisis de agua |

Total: 7 días con índice de 0.40 o más callados por `severity_min` (Gobernadora 3, DF 2, DDEC 1, AAA 1). Uno estaba bien callado; uno merecía aviso; dos eran el segundo día de un asunto ya avisado; tres no se etiquetaron.

## 6. Reglas por mención (para A4)

- **No existe ninguna.** `alert_rules` tiene 5 filas y las 5 son `crisis_threshold` (una por agencia; AAA y SGPR inactivas). No hay reglas `keyword`, `volume_spike`, `negative_sentiment` ni `metric_threshold`.
- `alert_history` tiene 88 filas en toda su historia y las 88 son de crisis: DDEC 27, SGPR 22, Gobernadora 16, AAA 15, DF 8. En la ventana: Gobernadora 14, SGPR 10, AAA 9, DF 8, DDEC 4.
- Para A4 no hay comportamiento que calibrar: hay que decidir si esas reglas se crean, no cómo se ajustan.

## 7. Días etiquetados

Regla (sección 7 del spec). Merecía aviso si cumple una: (1) hecho nuevo y negativo sobre la cuenta en dos o más medios; (2) una figura pública o institución que la señala; (3) queja ciudadana repetida, sobre lo usual, dos días o más. «Repetición»: el mismo asunto ya avisado en el episodio; no merece aviso nuevo. «Dudoso»: cumple la letra y el criterio lo discute. Sin nombres de particulares.

### DDEC

| Día | Valor final | Sev. | Menc. | Neg. | Aviso real (valor al avisar) | Sim. 0.40 | Sim. sugerido | Etiqueta | Evidencia |
|---|---|---|---|---|---|---|---|---|---|
| 07-14 | 0.231 | 0.603 | 34 | 16 | 1 (0.414) · fórmula anterior | — | — | **Merecía** (regla 2) | El presidente del Senado refiere a la subsecretaria de la Gobernación al PFEI y a Ética por gestiones ante el DDEC; circula el «Libro Blanco» sobre Politank. NotiCel, WAPA, Jay Fonseca. |
| 07-21 | 0.474 | 1 | 29 | 23 | — | sí | sí | **Merecía** (regla 1) | Salida del secretario de la Gobernación tras la denuncia jurada del exsecretario del DDEC. Cable de AP en 19 medios; WAPA, Primera Hora, Radio Isla. |
| 08-18 | 0.444 | 0.554 | 32 | 10 | — | sí | sí | **Merecía** (regla 1) | Organizaciones ambientales y profesionales exigen descartar la reforma de permisos, que concentra funciones en el DDEC. El Nuevo Día, NotiCel, Puerto Rico Posts, Prensa Latina. |
| 09-01 | 0.65 | 0.817 | 27 | 12 | — | sí | sí | No merecía | Columna de La Jornada (México) sobre la crisis de agua, replicada en 7 sitios; el DDEC es mención lateral. Más 4 quejas por la plataforma Juvempleo. 27 menciones. |
| 09-24 | 0.767 | 0.617 | 79 | 24 | 1 (0.414) · fórmula anterior | sí | sí | **Merecía** (regla 2) | El PFEI amplía su investigación al subsecretario del DDEC y el Senado refiere a exfuncionarios. 12 medios: El Nuevo Día, El Vocero, WAPA, Telemundo, NotiCel. |
| 10-13 | 0.502 | 0.574 | 39 | 12 | — | sí | sí | **Merecía** (regla 2) | El Senado aprueba la reforma de permisos; protesta frente al Capitolio y senadores del PPD la cuestionan. El Nuevo Día, Metro, TeleOnce. |
| 10-27 | 0.027 | 0.055 | 156 | 12 | — | — | — | No merecía | Volumen alto por comentarios bajo publicaciones propias del Mes de la Manufactura: 156 menciones, 12 negativas (8 %). Cero prensa negativa. |
| 10-28 | 0.22 | 0.123 | 167 | 20 | — | — | — | No merecía | Mismo hilo de comentarios bajo una publicación propia: 167 menciones, 20 negativas (12 %). Cero prensa negativa. |
| 11-03 | 0.868 | 0.814 | 82 | 36 | 1 (0.402) | sí | sí | **Merecía** (regla 2) | Ética Gubernamental radica querellas contra el exsecretario y la exsubsecretaria de la Gobernación por gestiones ante el DDEC; el PFEI investiga al subsecretario. 10 medios: El Nuevo Día, Primera Hora, NotiUno, NotiCel. |
| 11-04 | 0.447 | 0.353 | 81 | 18 | — | — | — | No merecía | Una nota de Metro cuestiona el repunte económico que anunció el DDEC: un solo medio. Comentarios críticos sueltos. |
| 11-18 | 0.912 | 0.857 | 92 | 46 | 1 (0.421) | sí | sí | Dudoso (regla 3) | 42 comentarios negativos en Facebook bajo el anuncio propio de una inversión de $217 millones y 100 empleos. Cero prensa negativa. Cumple la regla 3 solo si se cuenta el día 19 (9 comentarios más). |
| 11-19 | 0.265 | 0.504 | 41 | 12 | — | — | — | **Merecía** (regla 2) | La Junta de Control Fiscal exige al DDEC mejor planificación y coordinación. Dos notas de El Vocero (un solo medio). Siguen los comentarios del día 18. |

### Departamento de la Familia (DF)

| Día | Valor final | Sev. | Menc. | Neg. | Aviso real (valor al avisar) | Sim. 0.40 | Sim. sugerido | Etiqueta | Evidencia |
|---|---|---|---|---|---|---|---|---|---|
| 08-19 | 0.681 | 0.932 | 38 | 23 | — | sí | sí | **Merecía** (regla 2) | FICPRO y hogares de cuido prolongado reclaman a Familia el pago de deudas. 11 medios: El Vocero, Metro, NotiCel, NotiUno. |
| 09-02 | 0.558 | 0.557 | 50 | 18 | — | sí | sí | **Merecía** (regla 1) | Se suspende el servicio de amas de llaves a unos 1,650 adultos mayores por falta de contrato; un legislador denuncia inacción. 5 medios: Metro, NotiCel, Radio Isla. |
| 09-04 | 0.833 | 0.851 | 63 | 31 | — | sí | sí | **Merecía** (regla 2) | Un senador afirma que autoridades federales investigan a la secretaria; Servicios Generales anula una solicitud de propuestas. 9 medios: WAPA, Radio Isla, El Vocero. |
| 09-14 | 0.506 | 0.83 | 37 | 18 | — | sí | — | **Merecía** (regla 1) | Familia desconoce el paradero de 39 menores bajo su tutela; la gobernadora lo reconoce. WAPA, Metro, NotiUno, Jay Fonseca. |
| 09-28 | 0.904 | 0.917 | 77 | 45 | — | sí | sí | **Merecía** (regla 1) | Piden la renuncia a la administradora de la ADSEF; cierre del hogar donde murió un bebé. 10 medios: Telemundo, El Nuevo Día, El Vocero. |
| 09-29 | 0.955 | 0.911 | 240 | 138 | — | sí | sí | Repetición | Escala el caso ADSEF: el Senado refiere a Justicia las alegaciones sobre el contrato de Star Academy. 17 medios. |
| 09-30 | 1 | 1 | 322 | 247 | — | sí | sí | Repetición | Mismo caso: la secretaria responde a la exjefa de la ADSEF. 16 medios; 322 menciones. |
| 10-01 | 0.959 | 1 | 208 | 156 | — | sí | sí | Repetición | Mismo caso: un documento del Senado contradice la versión sobre el contrato de $38 millones. 18 medios. |
| 10-02 | 0.744 | 1 | 133 | 106 | — | sí | sí | Repetición | Mismo caso: el presidente del Senado publica evidencia. 12 medios. |
| 10-05 | 0.608 | 0.95 | 116 | 73 | — | sí | sí | **Merecía** (regla 2) | Tras dos días bajo el umbral: investigaciones simultáneas de Justicia, la Inspectora General y el Senado. 15 medios. |
| 10-06 | 0.776 | 0.816 | 299 | 156 | — | sí | sí | Repetición | Mismo caso: un representante pide la renuncia de la secretaria; nuevos documentos. 15 medios. |
| 10-07 | 0.982 | 0.964 | 602 | 391 | — | sí | sí | Repetición | Mismo caso, día pico: vista del Senado con la secretaria y la exjefa de la ADSEF. 602 menciones, 391 negativas. |
| 10-08 | 1 | 1 | 547 | 389 | — | sí | sí | Repetición | Mismo caso: la fiscalía federal se expresa sobre el contrato. 547 menciones. |
| 10-09 | 0.628 | 1 | 189 | 143 | — | sí | sí | Repetición | Mismo caso: la empresa evaluadora exige rectificar. 13 medios. |
| 10-10 | 0.401 | 1 | 40 | 31 | — | sí | — | Repetición | Mismo caso: un sindicato exige la destitución; denuncian salarios de $7,000 en un centro de llamadas. 4 medios. |
| 10-13 | 0.419 | 0.972 | 53 | 35 | — | sí | — | **Merecía** (regla 2) | Una exdirectora legal de la ADSEF declara ante el FBI; FICPRO denuncia deudas con hogares. El Nuevo Día, Radio Isla. |
| 10-16 | 0.548 | 0.885 | 235 | 137 | 1 (0.469) · fórmula anterior | sí | — | **Merecía** (regla 1) | «Otro viaje y otro contrato» de la secretaria; un representante critica su presencia en un acto de la gobernadora. 19 medios (Telemundo, WAPA, El Nuevo Día). |
| 10-17 | 0.443 | 0.891 | 97 | 57 | — | sí | — | **Merecía** (regla 1) | Una madre exige respuestas por la muerte de su hijo en un hogar de Familia (más de 16,000 interacciones); filas de cientos por el PAN. 7 medios. |
| 10-19 | 0.429 | 0.894 | 83 | 49 | — | sí | — | **Merecía** (regla 2) | La secretaria de Justicia confirma que investigará; nuevos documentos de El Nuevo Día sobre NOLA Education. 7 medios. |
| 10-20 | 0.578 | 0.965 | 212 | 138 | — | sí | sí | Repetición | Mismo asunto del día 19: investigación preliminar; la gobernadora no responde si le tiene confianza. 12 medios. |
| 10-21 | 0.704 | 1 | 281 | 209 | 1 (0.612) · fórmula anterior | sí | sí | Repetición | Mismo tramo, con hecho nuevo: una exempleada demanda a la secretaria por acoso laboral. 14 medios. |
| 10-22 | 0.503 | 0.896 | 207 | 125 | — | sí | — | Repetición | Mismo tramo: se anuncian seis demandas más; menores duermen en oficinas de Familia. 14 medios. |
| 10-23 | 0.494 | 0.987 | 110 | 75 | — | sí | — | Repetición | Mismo tramo: un senador del PNP dice que debe renunciar; la empresa evaluadora demanda por $2.5 millones. 12 medios. |
| 10-31 | 0.406 | 0.987 | 44 | 30 | — | sí | — | **Merecía** (regla 1) | NOLA Education contradice el testimonio jurado de la secretaria sobre un viaje; editorial de El Nuevo Día pide su renuncia. 9 medios. |
| 11-01 | 0.403 | 1 | 41 | 29 | — | sí | — | Repetición | Mismo asunto del día 31: La Fortaleza deja en la secretaria las explicaciones. 9 medios. |
| 11-02 | 0.439 | 0.829 | 155 | 95 | 1 (0.401) | sí | — | Repetición | Mismo tramo: la secretaria es referida a autoridades federales. 11 medios. |
| 11-12 | 0.53 | 1 | 82 | 64 | 1 (0.401) | sí | — | **Merecía** (regla 2) | El Senado anuncia votación para exigir la destitución; nuevos referidos a cuatro agencias. 11 medios. |
| 11-13 | 0.493 | 1 | 73 | 58 | 1 (0.401) | sí | — | Repetición | Mismo asunto: el Senado pospone la votación. 13 medios. |
| 11-16 | 0.929 | 0.858 | 299 | 199 | 1 (0.402) | sí | sí | **Merecía** (regla 1) | Renuncia la secretaria de la Familia. 25 medios (AP, El Nuevo Día, WAPA). |
| 11-17 | 0.816 | 0.905 | 239 | 164 | 1 (0.403) | sí | sí | Repetición | Segundo día de la renuncia: informe legislativo con 22 referidos. 16 medios. |
| 11-18 | 0.482 | 0.895 | 98 | 67 | 1 (0.4) | sí | — | Repetición | Tercer día: cuestionan que se quede hasta fin de año. 14 medios. |

### Gobernadora

| Día | Valor final | Sev. | Menc. | Neg. | Aviso real (valor al avisar) | Sim. 0.40 | Sim. sugerido | Etiqueta | Evidencia |
|---|---|---|---|---|---|---|---|---|---|
| 07-20 | 0.456 | 0.581 | 56 | 17 | — | sí | — | **Merecía** (regla 2) | El PFEI pide más tiempo en una pesquisa a una allegada; un sindicato y una senadora exigen la salida del secretario de la Gobernación. 7 medios: WAPA, TeleOnce, Jay Fonseca. |
| 07-21 | 0.713 | 0.426 | 222 | 55 | — | — | — | Repetición | Sale el secretario de la Gobernación; la oposición dice que no basta. 21 medios (AP, El Nuevo Día, El Vocero, Metro). Mismo asunto del día 20, pero es el pico: 222 menciones. |
| 08-12 | 0.762 | 0.677 | 131 | 48 | 2 (0.401, 0.473) · fórmula anterior | sí | sí | **Merecía** (regla 2) | Paro de la unión UIA de la AAA con marcha a La Fortaleza; la unión responde a expresiones de la gobernadora. 12 medios: El Nuevo Día, WAPA, Primera Hora, NotiUno. |
| 08-22 | 0.548 | 0.894 | 58 | 32 | 1 (0.404) · fórmula anterior | sí | sí | **Merecía** (regla 2) | Protesta y choque con la Policía frente a una recaudación de fondos; Bad Bunny pide su renuncia en concierto. 13 medios: Telemundo, El Nuevo Día, El Vocero, Metro. |
| 08-23 | 0.88 | 1 | 72 | 52 | 2 (0.4, 0.544) · fórmula anterior | sí | sí | Repetición | El pedido de renuncia de Bad Bunny da la vuelta en 37 medios internacionales (Fox News, Cadena SER, El Universo). Mismo asunto del día 22. |
| 08-24 | 0.528 | 0.587 | 110 | 40 | 1 (0.408) · fórmula anterior | sí | sí | Repetición | Cola del mismo asunto en prensa extranjera (USA Today, Hola) y crítica por su viaje a Nueva York durante el racionamiento. 20 medios. |
| 09-10 | 0.294 | 0.347 | 115 | 31 | 1 (0.413) · fórmula anterior | — | — | No merecía | Asuntos sueltos sin hecho dominante: contrato de Power Expectations, fondos para Miss Universe, pancartas en Aibonito. El valor final del día es 0.294. |
| 10-07 | 0.689 | 0.561 | 99 | 33 | — | sí | sí | **Merecía** (regla 2) | Vista del Senado: la exjefa de la ADSEF declara bajo juramento y menciona a la gobernadora; FICPRO y empleados de Familia le piden intervenir. 15 medios. |
| 10-08 | 0.81 | 0.62 | 117 | 42 | 1 (0.416) · fórmula anterior | sí | sí | Repetición | Segundo día: el PPD pide destituir a la secretaria de la Familia y la gobernadora descalifica el testimonio. 12 medios. |
| 10-20 | 0.706 | 0.53 | 121 | 40 | — | sí | sí | **Merecía** (regla 1) | Documentos de El Nuevo Día sobre pagos adelantados a NOLA Education; Telemundo: la gobernadora guarda silencio sobre su secretaria. 17 medios. |
| 10-25 | 0.417 | 0.798 | 50 | 22 | — | sí | — | **Merecía** (regla 2) | La ACLU la responsabiliza por los operativos de ICE y la SIP denuncia deterioro del acceso a la información. 13 medios: Primera Hora, NotiCel, El Nuevo Día; un video ciudadano pasa de 20,000 interacciones. |
| 11-02 | 0.698 | 0.788 | 88 | 40 | 1 (0.412) | sí | sí | **Merecía** (regla 2) | El presidente del Senado la culpa por la controversia en Familia y un senador anuncia referidos; maestros exigen el pago de la Carrera Magisterial. 14 medios. |
| 11-03 | 0.253 | 0.213 | 217 | 54 | — | — | — | **Merecía** (regla 2) | La jueza presidenta del Tribunal Supremo lamenta que firmara la reforma judicial; choque público con el presidente del Senado. 16 medios. Asunto distinto al del día 2. |
| 11-04 | 0.525 | 0.528 | 112 | 41 | 1 (0.412) | sí | sí | No merecía | Continuación de los asuntos de los días 2 y 3 (Familia, reforma judicial), sin hecho nuevo dominante. 14 medios. |
| 11-05 | 0.795 | 0.83 | 107 | 52 | 1 (0.403) | sí | sí | **Merecía** (regla 2) | Marcha de maestros a La Fortaleza; tres asociaciones de periodistas reclaman que cese de obstaculizar a la prensa. 18 medios. |
| 11-06 | 0.547 | 0.579 | 112 | 45 | 1 (0.408) | sí | sí | **Merecía** (regla 2) | Congresistas y el comisionado residente repudian las redadas de ICE y critican su colaboración. 23 medios (El Nuevo Día, Infobae, Swissinfo). |
| 11-16 | 0.81 | 0.619 | 163 | 68 | 1 (0.409) | sí | sí | **Merecía** (regla 1) | Renuncia la secretaria de la Familia; el presidente del Senado reclama que sea inmediata. 20 medios (El Nuevo Día, Primera Hora, La Nación, AP). |
| 11-17 | 0.565 | 0.426 | 165 | 59 | — | — | — | Repetición | Segundo día de la renuncia: senadores cuestionan que se quede hasta el 31 de diciembre. 19 medios. |
| 11-19 | 0.081 | 0.162 | 238 | 54 | — | — | — | Dudoso (regla 2) | El presidente del Senado dice que su reelección «no es viable». 15 medios. Disputa de partido con 23 % de negativas, por debajo de lo usual; 238 menciones. |
| 11-27 | 0.516 | 0.898 | 70 | 39 | 1 (0.41) | sí | sí | **Merecía** (regla 1) | Marcha del «Día de la Indignación Nacional» en Hato Rey, con miles de personas. 20 medios (Univision, WAPA, Chicago Tribune). |

### AAA (en pausa desde el 22-oct)

| Día | Valor final | Sev. | Menc. | Neg. | Aviso real (valor al avisar) | Sim. 0.40 | Sim. sugerido | Etiqueta | Evidencia |
|---|---|---|---|---|---|---|---|---|---|
| 08-03 | 0.682 | 0.669 | 60 | 27 | — | sí | sí | **Merecía** (regla 1) | Avería deja sin agua a 50,000 clientes; protesta «Exigimos Agua»; la Junta de Control Fiscal recorta $30 millones. 8 medios: El Nuevo Día, El Vocero, WAPA, WKAQ, TeleOnce. |
| 08-04 | 0.924 | 0.848 | 124 | 65 | 2 (0.402, 0.548) · fórmula anterior | sí | sí | Repetición | Misma crisis de agua, segundo día: manifestación en San Juan y el alcalde exige calendario de racionamiento. 17 medios. |
| 08-05 | 0.936 | 0.872 | 104 | 58 | 1 (0.408) · fórmula anterior | sí | sí | Repetición | Tercer día: plan de racionamiento de Carraízo, reclamos de Loíza, industriales y un representante del PPD. 18 medios. |
| 08-06 | 0.794 | 0.587 | 135 | 63 | 1 (0.409) · fórmula anterior | sí | sí | Repetición | Cuarto día: empieza el racionamiento para 180,000 abonados; el presidente del Senado critica a la AAA. 15 medios. |
| 08-07 | 0.732 | 0.464 | 154 | 67 | 1 (0.403) · fórmula anterior | — | — | **Merecía** (regla 2) | Un juez ordena comparecer al presidente de la AAA bajo advertencia de alguaciles; un senador pide que esté «preso». 18 medios. Hecho nuevo dentro de la misma crisis. |
| 08-08 | 0.125 | 0.283 | 51 | 19 | 1 (0.416) · fórmula anterior | — | — | No merecía | Cola de la crisis: opinión y prensa extranjera sobre el racionamiento; sin hecho nuevo. El valor final del día es 0.125. |
| 08-11 | 0.962 | 0.924 | 126 | 78 | 1 (0.401) · fórmula anterior | sí | sí | **Merecía** (regla 2) | La unión UIA convoca un paro de 24 horas en la AAA. 19 medios: El Nuevo Día, El Vocero, WAPA, Radio Isla, NotiCel. |
| 08-12 | 0.549 | 0.572 | 107 | 54 | 2 (0.416, 0.554) · fórmula anterior | sí | sí | Repetición | El paro de la UIA, en curso, con manifestación frente a La Fortaleza. 17 medios. |
| 10-15 | 0.469 | 0.873 | 23 | 12 | — | sí | sí | Dudoso (regla 1) | Arresto de un empleado de la AAA por hurto en una tienda en horas laborables y con vehículo oficial. 8 medios (WAPA, NotiUno, Metro). Nota policial; 23 menciones. |

## 8. Lo que no se pudo comprobar

- **El valor dentro del día.** Solo hay valor final. No se sabe a qué hora cruzó cada día, ni cuánto retrasaría el aviso un umbral más alto. Los 14 avisos reales salieron a 0.40–0.42 con cierres de 0.44 a 0.93: en los días grandes, 0.46 o 0.55 serían horas de retraso, no un aviso menos. No está medido.
- **Días que cruzaron y volvieron a bajar.** Un día que pasó de 0.40 a media tarde y cerró abajo no aparece en la simulación. Desde el 30-oct no hubo ninguno que avisara (real y simulado coinciden).
- **Los avisos anteriores al 30-oct** se decidieron con otra fórmula. Las etiquetas de esos días valen para los valores recalculados, no para juzgar aquellos correos.
- **AAA** solo tiene 104 días y ninguno con la fórmula vigente en producción.
- **La cobertura de DF** se midió sobre los snapshots (15-jul); `coverage.ts` la mide sobre menciones (el CLAUDE.md dice 28-jul). Entre esas fechas no hay ningún día sobre 0.40.
- **Las etiquetas son de una sola lectura**, hechas por el agente sobre títulos, medios y resúmenes NLP, no sobre el texto completo. En Gobernadora la regla 2 se cumple casi cualquier día (siempre hay una figura pública que la critica); se aplicó solo cuando ese señalamiento era la noticia del día en varios medios. Es un criterio, y cambia el conteo.
- **Los días bajo 0.40** no se etiquetaron, salvo los picos de negativas. No se sabe cuántos días merecidos hay entre 0.30 y 0.40: a 0.35 avisarían 4 días más en DF y 2 en Gobernadora, sin leer.
- **El efecto del reaviso a 48 o 72 h** es una simulación diaria. El aviso por un hecho nuevo dentro de un episodio abierto (DF 17-oct, 21-oct) se perdería con la espera larga; no se midió cuántos.
- **SGPR** quedó fuera (sin recogida desde el 1-sep).

## 9. Cómo repetirlo

```bash
set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
node_modules/.bin/tsx scripts/backtest-alertas.ts --hasta 2026-12-07 \
  --etiquetas docs/tecnica/backtest-alertas-eco-2026-12-etiquetas.json --json <salida.json>
# para volver a leer los días (3 consultas por día): añade --menciones <carpeta>
```
