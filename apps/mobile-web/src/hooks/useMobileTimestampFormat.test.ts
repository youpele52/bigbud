import { afterEach, expect, it, vi } from "vitest";
import { readMobileTimestampFormat, setMobileTimestampFormat } from "./useMobileTimestampFormat";

afterEach(() => vi.unstubAllGlobals());

it("stores device-local clock choices and signals mounted mobile screens", () => {
  const data = new Map<string, string>();
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
    },
    dispatchEvent,
  });
  expect(readMobileTimestampFormat()).toBe("locale");
  for (const choice of ["24-hour", "12-hour", "locale"]) {
    setMobileTimestampFormat(choice);
    expect(readMobileTimestampFormat()).toBe(choice);
  }
  setMobileTimestampFormat(null);
  expect(dispatchEvent).toHaveBeenCalledTimes(3);
});
