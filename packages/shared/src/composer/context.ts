/**
 * Contexto común de los prompts del motor: agencia, periodo, hechos con
 * marcadores y muestras anotadas (port de `ctx` y `samples_txt` del prototipo).
 */
import { peakDaysContext } from './editorial';
import { factsBlock, type FactPackage } from './facts';
import { interpretationContext } from './interpretation';
import type { ComposerProfile } from './profiles';
import { samplesBlock } from './samples';
import type { AnnotatedSampleSet, ComposerInput } from './types';

export interface PromptContext {
  /** Agencia, periodo y bloque de hechos. */
  header: string;
  /** Muestras anotadas. */
  samples: string;
}

export function buildPromptContext(profile: ComposerProfile, input: ComposerInput, pkg: FactPackage, samples: AnnotatedSampleSet): PromptContext {
  const tz = input.window.timeZone ?? 'America/Puerto_Rico';
  const w = input.window;
  const lines: string[] = [`AGENCIA: ${input.agency.name}${input.agency.shortName ? ` (abreviada: ${input.agency.shortName})` : ''}`];
  if (profile.scope === 'day') {
    lines.push(`PERIODO: ${w.startYmd} a ${w.endYmd} (días calendario cerrados en ${tz}). DÍA QUE SE RESUME: ${pkg.dayLabel}.`);
  } else {
    let p = `PERIODO QUE SE RESUME: del ${pkg.startLabel} al ${pkg.endLabel} (${pkg.windowDays} días calendario cerrados en ${tz}).`;
    if (w.prevStartYmd && w.prevEndYmd) p += ` PERIODO PREVIO DE COMPARACIÓN: ${w.prevStartYmd} a ${w.prevEndYmd}.`;
    lines.push(p);
  }
  const editorial = !!profile.shape.editorial;
  let header: string;
  if (editorial) {
    // «Primera plana»: las cifras son contexto para entender el periodo, no
    // material del texto. Solo la comparación del semanal puede citar una, por
    // marcador; el diario no lleva marcadores, así que sus hechos van sin llaves.
    const withMarkers = profile.shape.comparison;
    const rule = withMarkers
      ? 'cifras calculadas por código, que el correo ya muestra en sus tarjetas, sus tablas y su gráfica. Sirven para entender el periodo: NO se escriben en el texto. Única excepción: cada ítem de comparison puede citar UNA con su marcador'
      : 'cifras calculadas por código, que el correo ya muestra en sus tarjetas, sus tablas y su gráfica. Sirven para entender el periodo: NO se escriben en el texto';
    // El nivel a 14 y 28 días y las cifras de cada asunto tienen su tarjeta y su
    // tabla, y el texto no los cita: no se le ofrecen al redactor como hechos.
    const shown = Object.fromEntries(Object.entries(pkg.facts).filter(([id]) => !/^(level_|issue_\d+_)/.test(id)));
    header = `${lines.join('\n')}\n\nHECHOS (${rule}):\n${factsBlock(shown, withMarkers)}\n\n`;
  } else {
    header = `${lines.join('\n')}\n\nHECHOS (únicas cifras permitidas; refiérelas con el marcador):\n${factsBlock(pkg.facts)}\n\n`;
  }
  const interp = interpretationContext(input.sustainedLevel, input.openIssues, { editorial });
  if (interp) header += `${interp}\n\n`;
  if (editorial) {
    const peaks = peakDaysContext(pkg);
    if (peaks) header += `${peaks}\n\n`;
  }
  if (input.extraContext?.trim()) header += `CONTEXTO ADICIONAL:\n${input.extraContext.trim()}\n\n`;
  const s = samplesBlock(samples, { includeToday: profile.includeTodaySamples, windowDays: pkg.windowDays });
  return { header, samples: s };
}
