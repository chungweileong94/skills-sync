import stringWidth from "string-width";
import { clean } from "../common.ts";

const printableAscii = /^[\x20-\x7e]+$/;

export function crop(raw: string, width: number) {
  const value = clean(raw);
  if (width <= 0) return "";
  const size = stringWidth(value);
  if (size <= width) return value + " ".repeat(width - size);
  if (printableAscii.test(value)) return value.slice(0, width - 1) + "…";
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
  if (printableAscii.test(value)) {
    const room = Math.max(0, limit - stringWidth(prefix));
    return prefix + value.slice(value.length - room);
  }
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
    const value = clean(raw);
    if (width > 0 && printableAscii.test(value)) {
      for (let i = 0; i < value.length; i += width) out.push(value.slice(i, i + width));
      continue;
    }
    let row = "",
      size = 0;
    for (const char of value) {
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
