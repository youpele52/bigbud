import { stripVTControlCharacters } from "node:util";
import { redactMcpText, validateMcpAction } from "../../providerMcp.ts";
import { isRecord } from "../Pi/Adapter.utils.ts";

// Never search inside model context, pasted code or an expanded prompt for a command.
export function ohMyPiCommand(text: string): string | undefined {
  const command = text.trim();
  if (
    /^\/(?:compact(?:\s.*)?|plan(?: (?:on|off))?|context|usage|session|help|todo)$/u.test(command)
  )
    return command;
  if (command === "/mcp" || command === "/mcp list") return "/mcp list";
  const match = /^\/mcp (enable|disable) ([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/u.exec(command);
  if (!match) return;
  const action = validateMcpAction({
    type: "toggle",
    serverName: match[2]!,
    enabled: match[1] === "enable",
  });
  return action.ok ? command : undefined;
}

export function isInfoCommand(command: string) {
  return ["/context", "/usage", "/session", "/todo", "/help"].includes(command);
}

export function infoOutput(command: string, output: unknown) {
  if (!isInfoCommand(command) || typeof output !== "string" || output.length > 65536) return;
  const lines = stripVTControlCharacters(output).split(/\r?\n/u);
  const visible =
    command === "/session"
      ? lines.filter((line) => /^(Fast tier|Slow mode|Computer use|Computer prelude): /u.test(line))
      : lines;
  return redactMcpText(visible.join("\n")).trim().slice(0, 16000);
}

export function supportsBuiltin(catalog: unknown, command: string) {
  if (!isRecord(catalog) || !Array.isArray(catalog.commands)) return false;
  const [token, verb] = command.split(" ");
  const name = token?.slice(1);
  const matches = catalog.commands.filter((entry) => isRecord(entry) && entry.name === name);
  const entry = matches[0];
  if (matches.length !== 1 || !isRecord(entry) || entry.source !== "builtin") return false;
  if (name !== "mcp") return isInfoCommand(command);
  return (
    !!verb &&
    Array.isArray(entry.subcommands) &&
    entry.subcommands.some((item: unknown) => isRecord(item) && item.name === verb)
  );
}

/** RPC emits human-readable configuration, not connection health. Drop locations, argv and errors. */
export function mcpOutput(command: string, output: unknown): string | undefined {
  if (typeof output !== "string" || output.length > 65536) return;
  const text = output.trim();
  if (command === "/mcp list") {
    if (text === "No MCP servers configured.") return text;
    const lines = text.split("\n");
    if (lines.length > 64) return;
    const names = [];
    for (const line of lines) {
      const match =
        /^([A-Za-z0-9][A-Za-z0-9_.-]{0,127}) \| [a-z0-9-]+ \| (enabled|disabled) \| .* \[(user|project)\]$/u.exec(
          line,
        );
      if (!match) return;
      names.push(`- ${match[1]}: ${match[2]} (${match[3]})`);
    }
    return `MCP configuration (not connection status):\n${names.join("\n")}`;
  }
  const [, verb, name] = command.split(" ");
  const expected = `Server "${name}" ${verb}d`;
  if (
    ![`${expected}.`, `${expected} (user config).`, `${expected} (project config).`].includes(text)
  )
    return;
  return `${text} Restart the oh-my-pi session to apply the change.`;
}
