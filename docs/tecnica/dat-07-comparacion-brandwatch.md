# DAT-07 · Comparación de ECO contra Brandwatch

Corte: 15 de diciembre de 2026; arreglo y recarga, 22 de diciembre. Ventana: 10 de noviembre al 9 de diciembre de
2026 (30 días, por fecha de publicación, hora de Puerto Rico).

## Resultado

| Agencia | Brandwatch sin X | ECO | Coincidencia |
|---|---|---|---|
| Gobernadora | 4,181 | 4,051 | 96.9 % |
| DDEC | ~1,339 (estimado) | 1,297 | ~96.9 % |
| Familia (auditoría del 28-oct) | — | — | ~94 % |

Las dos primeras filas son los totales del 10-dic. La cifra de DDEC es
estimada: Brandwatch cuenta dos veces una publicación que entra por dos
búsquedas y ECO la guarda una sola vez.

X queda fuera de la comparación: es el 41 % del volumen de Gobernadora y el
15 % del de DDEC, Brandwatch lo entrega sin texto y ECO no lo guarda.

## Los tres huecos, mención por mención (15-dic)

Se bajaron de Brandwatch las menciones de cada hueco y se buscó cada una en
ECO por su identificador. Los totales de Brandwatch son algo mayores que los
del 10-dic porque Brandwatch siguió añadiendo menciones de esos mismos días.

| Hueco | Brandwatch | En ECO | Faltan | Coincidencia |
|---|---|---|---|---|
| Noticias de Gobernadora | 2,023 | 1,986 | 37 | 98.2 % |
| YouTube de Gobernadora | 116 | 23 | 93 | 19.8 % |
| Instagram público de DDEC | 74 | 73 | 1 | 98.6 % |

**Instagram público de DDEC no era un hueco.** El 10-dic se comparó 74 contra
38 porque ECO guarda 39 de esas publicaciones con la etiqueta `instagram` (le
llegan también por la búsqueda del canal propio) y solo 34 como
`instagram_public`. Contando por identificador, están 73 de 74.

**Las 131 que sí faltan tienen la misma causa: Brandwatch las añadió tarde.**

- Las 37 noticias que faltan se añadieron entre 30 y 156 horas después de su
  fecha de publicación (mediana 55 h). Las 1,986 que están, mediana 4 h.
- Los 93 de YouTube que faltan, entre 49 y 415 horas después (mediana 186 h):
  58 son comentarios en videos y 35 son videos. Los 23 que están, mediana 13 h.
- La publicación de Instagram que falta se añadió 213 horas después.
- Ninguna mención que falte fue añadida dentro de las primeras 8 horas.

La ingesta mira hacia atrás de dos formas: cada corrida pide desde la última
mención recibida menos 8 horas (`INCREMENTAL_LOOKBACK_MS` en
`infra/lambda/ingestion/index.ts`) y un refresco diario a las 07:00 UTC vuelve
a pedir las últimas 48 horas. Una mención que Brandwatch indexa más tarde que
eso, con su fecha de publicación original, no se volvía a pedir. Los números
cuadran con esa explicación: ninguna de las 131 era recuperable con la ventana
de 48 horas, una de 14 días recuperaba 120 y una de 21 días las 131.

Entre las noticias que faltan, 13 de 37 son de newsbreak.com (agregador de
Estados Unidos) y 5 de teleonce.com.

**Qué significa para las cifras:** ECO no pierde lo que Brandwatch entrega a
tiempo. Pierde lo que Brandwatch incorpora con más de un día de retraso, que
en noticias es el 1.8 % y en YouTube es la mayoría (YouTube pesa poco: 116 de
4,181 menciones de Gobernadora).

**Arreglo: repaso largo diario.** Un tercer barrido (`sweepLastDays: 21`, regla
`LateArrivalSweep`, 08:00 UTC) vuelve a pedir los últimos 21 días sin X, en
páginas de 2,000, y encola solo lo que ECO no tiene. Costo estimado: unas 9
peticiones al día, espaciadas 30 segundos, con tope de 16 y cediendo si la
cuenta llega a 24 de 30. Ver `infra/lambda/ingestion/sweep.ts`.

## Después del arreglo (22-dic)

Las cifras de arriba son la foto del 15-dic, antes del repaso. El 22-dic se
desplegó el repaso largo y se hizo una recarga única de noviembre.

**Primera corrida del repaso (21 días, del 1 al 21 de diciembre).** Usó 7
peticiones a Brandwatch en 184 segundos, con la cuenta en 8 de 24.

| Agencia | Revisadas | Recuperadas |
|---|---|---|
| Gobernadora | 3,089 | 102 |
| DF | 734 | 30 |
| DDEC (4 búsquedas) | 711 | 2 |

De las 134, se comprobaron 126 en la base minutos después (68 de YouTube y 42
noticias, entre otras); las otras 8 no se rastrearon.

**Recarga única de noviembre (1 al 30, hora de Puerto Rico).** El repaso tiene
tope de 31 días, así que noviembre se recargó aparte: se bajó de Brandwatch
todo lo que no es X (6 peticiones), se descartó lo que ECO ya tenía y el resto
se encoló en la cola de ingesta. Queda copia de lo encolado en el bucket de
crudos (`recarga-noviembre.json` por búsqueda, con fecha 2026-12-22).

| Agencia | Brandwatch sin X | Faltaban | Entraron |
|---|---|---|---|
| Gobernadora | 3,991 | 152 | 152 |
| DF | 2,578 | 310 | 276 |
| DDEC (4 búsquedas) | 2,026 | 9 | 9 |

De las 152 de Gobernadora, 100 eran de YouTube y 26 noticias. De las 310 de
DF, 157 eran de YouTube y 118 de Facebook.

Las 34 de DF que no entraron (26 de Facebook) las consumió el procesador sin
error y no quedaron en la cola de fallidos. La hipótesis es que las descartó
por duplicadas contra los exportes importados de DF; no está confirmada.

No se volvió a calcular el porcentaje de coincidencia de la ventana del
10-nov al 9-dic después de la recarga: la próxima comparación mensual lo dirá.

**Pendiente de infraestructura.** La regla diaria se creó a mano
(`eco-ingestion-late-arrival-sweep-manual`, 08:00 UTC). Hay que borrarla
cuando un deploy de EcoWorkers cree `LateArrivalSweep`, para que el repaso no
corra dos veces.

## Método para repetirlo cada mes

Cuota: Brandwatch permite unas 30 peticiones cada 10 minutos por cuenta y la
ingesta usa parte. Antes de empezar, leer en el log de `eco-ingestion` la
línea `CUOTA-USADA max=N techo=24`. Un 429 también gasta cuota: no reintentar,
esperar 10 minutos.

1. **Totales (una petición por búsqueda).** Pedir a Brandwatch el conteo de la
   ventana por búsqueda y tipo de página, y contar en ECO con `eco-migration`
   (`custom-query`) las menciones de la agencia por `page_type` y
   `published_at` en la misma ventana. La ventana va de las 04:00 UTC del
   primer día a las 04:00 UTC del día siguiente al último.
2. **Restar X** de los dos lados y, en agencias con varias búsquedas, descontar
   lo que entra por más de una.
3. **Cruce mención por mención de cada diferencia** (una petición por hueco):

   ```bash
   set -a && source .env && set +a
   export BW_TOKEN=$(aws secretsmanager get-secret-value \
       --secret-id eco/brandwatch-token --query SecretString --output text)
   python3 scripts/bw-gap-audit.py gobernadora 2003987440 news \
       2026-11-10 2026-12-09 --cache /tmp/dat07
   ```

   El script dice cuántas están, cuántas faltan, con qué etiqueta las guarda
   ECO y cuánto tardó Brandwatch en añadir unas y otras. Con `--cache` repetir
   el análisis no gasta cuota.
4. **Comparar siempre por identificador, no por etiqueta**: una misma
   publicación puede estar en ECO como `instagram` y en Brandwatch como
   `instagram_public`.

La corrida del 15-dic usó cuatro peticiones a Brandwatch, sin avisos de límite
y con la ingesta funcionando.
