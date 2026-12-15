# DAT-07 · Comparación de ECO contra Brandwatch

Corte: 15 de diciembre de 2026. Ventana: 10 de noviembre al 9 de diciembre de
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

La ingesta pide a Brandwatch las menciones desde la fecha de la última
recibida menos 8 horas (`INCREMENTAL_LOOKBACK_MS` en
`infra/lambda/ingestion/index.ts`). Una mención que Brandwatch indexa días
después, con su fecha de publicación original, queda detrás de ese punto y ECO
no vuelve a pedirla. No es una prueba cerrada: algunas menciones añadidas
tarde sí están en ECO, porque entraron por otra búsqueda o por una recarga.

Entre las noticias que faltan, 13 de 37 son de newsbreak.com (agregador de
Estados Unidos) y 5 de teleonce.com.

**Qué significa para las cifras:** ECO no pierde lo que Brandwatch entrega a
tiempo. Pierde lo que Brandwatch incorpora con más de un día de retraso, que
en noticias es el 1.8 % y en YouTube es la mayoría (YouTube pesa poco: 116 de
4,181 menciones de Gobernadora).

**Arreglo posible, no hecho:** un repaso diario que vuelva a pedir los últimos
14 a 21 días por búsqueda. Cuesta una petición por búsqueda al día y los
duplicados ya se descartan por `(agency_id, bw_resource_id)`.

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
