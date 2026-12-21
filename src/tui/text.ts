import stringWidth from "string-width";
import { clean } from "../common.ts";

export function crop(raw: string, width: number) {
  const value = clean(raw);
  if (width <= 0) return "";
  const size = stringWidth(value);
  if (size <= width) return value + " ".repeat(width - size);
  let result = "",
    used = 0;
  for (const char of value) {
    const w = stringWidth(char);
    if (used + w >= width) break;
    result += char;
    used += w;
  }
  return result + "…" + " ".repeat(width - used - 1);
}
export function shorten(value: string, limit: number) {
  if (stringWidth(value) <= limit) return value;
  const prefix = crop(value, Math.min(12, Math.floor(limit / 2))).trimEnd();
  let tail = "";
  for (const char of Array.from(value).toReversed()) {
    if (stringWidth(prefix + char + tail) > limit) break;
    tail = char + tail;
  }
  return prefix + tail;
}

export function wrap(lines: string[], width: number) {
  const out: string[] = [];
  for (const raw of lines) {
    let row = "",
      size = 0;
    for (const char of clean(raw)) {
      const w = stringWidth(char);
      if (size + w > width) {
        out.push(row);
        row = "";
        size = 0;
      }
      row += char;
      size += w;
    }
    out.push(row);
  }
  return out;
}
