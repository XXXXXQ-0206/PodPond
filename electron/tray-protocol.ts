export const MAX_TRAY_LINE = 16_384;

export function parseTrayEvent(line: string) {
  if (!line || line.length > MAX_TRAY_LINE) return null;
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== "object" || !("type" in value)) return null;
    switch (value.type) {
      case "tray.ready":
      case "tray.show":
      case "tray.toggle":
      case "tray.quit":
        return value.type;
    }
  } catch {
    // A malformed line must not be interpreted as a tray action.
  }
  return null;
}
