import type { TransferWarning } from "@bigbud/contracts/transfer/transfer.schema.ts";

export function TransferWarnings({ warnings }: { warnings: readonly TransferWarning[] }) {
  if (warnings.length === 0) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-warning-foreground">Transfer warnings</summary>
      <ul className="max-h-32 space-y-1 overflow-y-auto pt-1">
        {warnings.map((warning) => (
          <li
            key={`${warning.code}:${warning.entryPath ?? warning.message}`}
            className="break-words"
          >
            {warning.entryPath && <bdi>{warning.entryPath}: </bdi>}
            {warning.message}
          </li>
        ))}
      </ul>
    </details>
  );
}
