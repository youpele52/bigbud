import path from "node:path";

/**
 * Grok Build's home folder: `$GROK_HOME` when set, else `<home>/.grok`. Grok Build 2.x is the
 * CLI behind bigbud's "cursor" provider; its installer, sessions and skills all live here.
 */
export function grokHomeDirectory(
  home: string,
  grokHome: string | undefined = process.env.GROK_HOME,
): string {
  const value = grokHome?.trim();
  return value ? path.resolve(value) : path.join(home, ".grok");
}
