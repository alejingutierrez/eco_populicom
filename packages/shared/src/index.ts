export * from './types';
export * from './topics';
export * from './municipalities';
export * from './sources';
export * from './bunker-import';
export * from './coverage';
export * from './dates';
export * from './format-period';
export * from './aggregations';
export * from './metrics';
export * from './format/metrics-display';
export * from './email/chrome';
export * from './email/editorial';
// Cromo «Primera plana» (dic 2026): Diario, Semanal, Alerta y Crisis.
export * from './email/frontpage';
export * from './email/frontpage-blocks';
export * from './email/frontpage-kit';
export * from './email/instrument';
export * from './email/interpretation-blocks';
export * from './email/render-daily-report';
export * from './email/render-weekly-summary';
export * from './email/render-appointment-report';
export * from './email/render-crisis-alert';
export * from './email/render-simple-alert';
export * from './email/render-welcome';
export * from './prompts/constitution';
export * from './prompts/weekly-report-insights';
export * from './prompts/weekly-summary';
export * from './prompts/appointment-summary';
export * from './prompts/topic-description';
export * from './prompts/executive-briefing';
export * from './prompts/executive-summary';
export * from './prompts/briefing-emerging';
export * from './prompts/briefing-crisis';
export * from './prompts/crisis-editorial';
export * from './prompts/metric-insight';
export * from './prompts/metric-insight-cached';
export * from './prompts/chat';
export * from './prompts/full-report';
export * from './report';
export * from './narratives-math';
export * from './scrape-image';
export * from './media-mirror';
export * from './article-text';
// `./bedrock` se importa directamente desde lambdas via
// `@eco/shared/src/bedrock`. NO se re-exporta aquí porque trae el SDK
// `@aws-sdk/client-bedrock-runtime` al grafo de webpack de apps/web, que
// no tiene esa dep — y rompe el build de Next.js incluso si nadie llama
// invokeClaude desde el server route.
export * from './narrative-signals';
// Reglas de historias (mudadas de la página Narrativas), asuntos abiertos y
// nivel sostenido (INT-01): un solo cálculo para el correo y el Overview.
export * from './narratives/story-rules';
export * from './narratives/open-issues';
export * from './narratives/sustained-level';
// Motor de redacción agéntico (spec interpretación v1, sección 10). Su
// adaptador de Bedrock vive en `./composer/bedrock-llm` y tampoco se exporta
// aquí, por la misma razón que `./bedrock`.
export * from './composer';
export * from './crisis/episode';
export * from './ops/freshness';
export * from './alerts/rule-eval';
