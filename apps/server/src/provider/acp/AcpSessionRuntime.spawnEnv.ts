/**
 * How `AcpSpawnInput.env` combines with the server's environment. `"merge"` (the default) layers
 * it over `process.env`; `"replace"` passes it as the child's whole environment, so inherited
 * variables (for example `GEMINI_HOME` or Google API keys) never reach the agent.
 */
export type AcpSpawnEnvMode = "merge" | "replace";

export function resolveAcpSpawnEnv(
  env: Readonly<Record<string, string>> | undefined,
  envMode: AcpSpawnEnvMode | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> | undefined {
  if (!env) {
    // Nothing to merge; a replace with no env would start the child with an empty environment,
    // which no caller wants, so both modes inherit as before.
    return undefined;
  }
  return envMode === "replace" ? { ...env } : { ...baseEnv, ...env };
}
