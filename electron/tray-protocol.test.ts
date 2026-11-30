import { describe, expect, it } from "vitest";
import { MAX_TRAY_LINE, parseTrayEvent } from "./tray-protocol";

describe("native tray JSON lines", () => {
  it.each(["tray.ready", "tray.show", "tray.toggle", "tray.quit"])("accepts %s", (type) => {
    expect(parseTrayEvent(JSON.stringify({ type }))).toBe(type);
  });

  it.each(["", "null", "{}", "[]", "show", '{"type":"host.shutdown"}', " ".repeat(MAX_TRAY_LINE + 1)])(
    "ignores invalid input %#", (line) => expect(parseTrayEvent(line)).toBeNull(),
  );
});
