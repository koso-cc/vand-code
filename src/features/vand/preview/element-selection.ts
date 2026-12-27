export interface ElementSelection {
  tag: string;
  selector: string;
  id: string;
  classes: string[];
  role: string;
  ariaLabel: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
}

function boundedString(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
}

export function parseElementSelection(value: unknown): ElementSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const tag = boundedString(raw.tag, 40).toLowerCase();
  if (typeof raw.selector !== "string" || raw.selector.length > 240) return null;
  const selector = boundedString(raw.selector, 240);
  const sourceRect = raw.rect;
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(tag) || !selector || !sourceRect || typeof sourceRect !== "object") return null;
  const rect = sourceRect as Record<string, unknown>;
  const x = rect.x, y = rect.y, width = rect.width, height = rect.height;
  if (![x, y, width, height].every((number) => typeof number === "number" && Number.isFinite(number) && Math.abs(number) <= 100_000) ||
      (width as number) <= 0 || (height as number) <= 0) return null;
  const classes = Array.isArray(raw.classes)
    ? raw.classes.slice(0, 8).map((name) => boundedString(name, 48)).filter(Boolean)
    : [];
  return {
    tag,
    selector,
    id: boundedString(raw.id, 80),
    classes,
    role: boundedString(raw.role, 64),
    ariaLabel: boundedString(raw.ariaLabel, 120).replace(/\s+/g, " "),
    text: boundedString(raw.text, 160).replace(/\s+/g, " "),
    rect: { x: x as number, y: y as number, width: width as number, height: height as number },
  };
}

export function elementContext(selection: ElementSelection) {
  return JSON.stringify(selection);
}
