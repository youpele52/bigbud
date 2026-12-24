/** Reads the live xterm buffer for the prediction engine. */
import type { IBufferCell, Terminal } from "@xterm/xterm";
import type { PredictionScreen } from "./TerminalPrediction.engine";

const MAX_WRAPPED_ROWS = 8;

/** Autosuggestion colours: dim, bright black, the grey ramp, or a mid grey RGB. */
export function isSuggestion(cell: IBufferCell): boolean {
  if (cell.isDim()) return true;
  const color = cell.getFgColor();
  if (cell.isFgPalette()) return color === 8 || color >= 232;
  if (!cell.isFgRGB()) return false;
  const channels = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
  const low = Math.min(...channels);
  const high = Math.max(...channels);
  return high - low <= 16 && low >= 0x30 && high <= 0xc0;
}

export function terminalPredictionScreen(terminal: Terminal): PredictionScreen {
  const buffer = () => terminal.buffer.active;
  return {
    get cols() {
      return terminal.cols;
    },
    get cursorX() {
      return buffer().cursorX;
    },
    get row() {
      return buffer().baseY + buffer().cursorY;
    },
    get alternate() {
      return buffer().type === "alternate";
    },
    cell(x, row) {
      const cell = buffer().getLine(row)?.getCell(x);
      return cell
        ? { text: cell.getChars(), suggestion: isSuggestion(cell) }
        : { text: "", suggestion: false };
    },
    lineText(row) {
      let text = buffer().getLine(row)?.translateToString(false, 0, buffer().cursorX) ?? "";
      // A long password prompt wraps: its keyword can sit on an earlier row.
      for (let y = row; y > 0 && row - y < MAX_WRAPPED_ROWS && buffer().getLine(y)?.isWrapped; y--)
        text =
          (buffer()
            .getLine(y - 1)
            ?.translateToString(false) ?? "") + text;
      return text;
    },
  };
}
