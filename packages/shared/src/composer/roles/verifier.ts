/**
 * Rol 6, verificador final: el texto ya rellenado que se va a enviar + hechos
 * + muestras → oraciones que la evidencia contradice. Ver `../verifier.ts`.
 */
import { normalizeVerifierFindings, verifierUser, VERIFIER_SCHEMA, VERIFIER_SYSTEM, type VerifierFinding, type VerifierPromptInput } from '../verifier';
import { callRole, type RoleRuntime } from './call';

export function runVerifier(rt: RoleRuntime, input: VerifierPromptInput, model: string, maxTokens: number) {
  return callRole<VerifierFinding[]>(rt, {
    role: 'verifier',
    model,
    system: VERIFIER_SYSTEM,
    user: verifierUser(input),
    tool: { name: 'submit_findings', description: 'Entrega las oraciones que la evidencia contradice.', input_schema: VERIFIER_SCHEMA },
    maxTokens,
    normalize: normalizeVerifierFindings,
  });
}
