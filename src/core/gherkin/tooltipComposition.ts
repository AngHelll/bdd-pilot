import { TOOLTIP_MAX_CHARS } from "./theoryKnowledge";

export type TooltipSectionId = "identity" | "painted" | "limitation" | "history" | "declared";

export interface TooltipSection {
  id: TooltipSectionId;
  lines: readonly string[];
  /**
   * Leading lines kept until the protected state and the name no longer fit.
   * Identity and painted state use 1. A limitation that must survive a dropped census uses 1 or more.
   */
  protectedLines?: number;
}

const GAP = "\n\n";
/** Two trailing spaces keep a line break in the VS Code Markdown hover. */
const LINE = "  \n";
const DROP_FIRST: readonly TooltipSectionId[] = ["declared", "history"];
const TRIM_NEXT: readonly TooltipSectionId[] = ["limitation", "painted", "identity"];

/** Joins the sections that belong on a tooltip and keeps the result inside `max`. */
export function composeTooltip(
  sections: readonly TooltipSection[],
  truncation: string,
  max: number = TOOLTIP_MAX_CHARS,
): string {
  const notice = truncation.trim();
  const limit = Math.max(0, max);
  let active = sections.map(normalizeSection).filter((section) => section.lines.length > 0);

  const whole = render(active);
  if (whole.length <= limit) {
    return whole;
  }

  let omitted = false;
  for (const id of DROP_FIRST) {
    if (!active.some((section) => section.id === id)) {
      continue;
    }
    active = active.filter((section) => section.id !== id);
    omitted = true;
    const fitted = withNotice(render(active), notice, limit, true);
    if (fitted !== undefined) {
      return fitted;
    }
  }

  for (const id of TRIM_NEXT) {
    let section = active.find((item) => item.id === id);
    while (section && section.lines.length > Math.max(0, section.protectedLines ?? 0)) {
      section.lines = section.lines.slice(0, -1);
      if (section.lines.length === 0) {
        active = active.filter((item) => item.id !== id);
      }
      omitted = true;
      const fitted = withNotice(render(active), notice, limit, true);
      if (fitted !== undefined) {
        return fitted;
      }
      section = active.find((item) => item.id === id);
    }
  }

  return forceFit(active, notice, limit, omitted);
}

function normalizeSection(section: TooltipSection): TooltipSection {
  const lines: string[] = [];
  for (const line of section.lines) {
    const flat = line.replace(/\r\n/g, "\n");
    for (const part of flat.split("\n")) {
      if (part.trim().length > 0) {
        lines.push(part);
      }
    }
  }
  return {
    id: section.id,
    lines,
    protectedLines: section.protectedLines,
  };
}

function render(sections: readonly TooltipSection[]): string {
  return sections
    .map((section) => section.lines.join(LINE))
    .filter((body) => body.length > 0)
    .join(GAP);
}

function withNotice(body: string, notice: string, limit: number, omitted: boolean): string | undefined {
  if (!omitted) {
    return body.length <= limit ? body : undefined;
  }
  if (notice.length === 0) {
    return body.length <= limit ? body : undefined;
  }
  const combined = body.length === 0 ? notice : `${body}${GAP}${notice}`;
  return combined.length <= limit ? combined : undefined;
}

function forceFit(
  sections: TooltipSection[],
  notice: string,
  limit: number,
  omitted: boolean,
): string {
  const noticeCost = notice.length > 0 ? notice.length + GAP.length : 0;
  const usable = Math.max(0, limit - noticeCost);
  const pieces = sections
    .map((section) => ({ id: section.id, text: section.lines.join(LINE) }))
    .filter((piece) => piece.text.length > 0);

  const lengthOf = (): number =>
    pieces.map((piece) => piece.text).filter((text) => text.length > 0).join(GAP).length;

  const shrink = (id: TooltipSectionId, floor: number): void => {
    const piece = pieces.find((item) => item.id === id);
    if (!piece) {
      return;
    }
    while (lengthOf() > usable && piece.text.length > floor) {
      const over = lengthOf() - usable;
      const target = Math.max(floor, piece.text.length - Math.max(1, over));
      const next = shrinkLine(piece.text, target);
      piece.text = next.length < piece.text.length ? next : shrinkLine(piece.text, piece.text.length - 1);
      if (piece.text.length === 0) {
        break;
      }
    }
  };

  const paintedExists = pieces.some((piece) => piece.id === "painted" && piece.text.length > 0);
  shrink("identity", paintedExists ? 8 : 0);
  shrink("limitation", 0);
  shrink("painted", 0);
  if (lengthOf() > usable) {
    shrink("identity", 0);
  }

  const original = render(sections);
  const body = pieces.map((piece) => piece.text).filter((text) => text.length > 0).join(GAP);
  const safeBody = body.length <= usable ? body : shrinkLine(body, usable);
  const shortened = omitted || safeBody.length < original.length;
  if (!shortened || notice.length === 0) {
    return safeBody.length <= limit ? safeBody : shrinkLine(safeBody, limit);
  }
  if (safeBody.length === 0) {
    return shrinkLine(notice, limit);
  }
  const combined = `${safeBody}${GAP}${notice}`;
  return combined.length <= limit ? combined : shrinkLine(combined, limit);
}

/** Shortens one complete line without leaving a dangling escape or an open code span. */
export function shrinkLine(line: string, budget: number): string {
  if (budget <= 0) {
    return "";
  }
  if (line.length <= budget) {
    return line;
  }
  if (line.startsWith("**") && line.endsWith("**") && line.length >= 4 && budget >= 5) {
    const inner = shrinkPlain(line.slice(2, -2), budget - 4);
    const wrapped = `**${inner}**`;
    if (wrapped.length <= budget && wrapped.endsWith("**")) {
      return wrapped;
    }
  }
  return shrinkPlain(line, budget);
}

function shrinkPlain(line: string, budget: number): string {
  const ellipsis = "…";
  if (budget <= ellipsis.length) {
    return ellipsis.slice(0, budget);
  }
  let end = budget - ellipsis.length;
  while (end > 0 && line[end - 1] === "\\") {
    end--;
  }
  let slice = line.slice(0, end);
  while (unescapedBackticks(slice) % 2 === 1) {
    const at = lastUnescapedBacktick(slice);
    slice = at >= 0 ? slice.slice(0, at) : slice.replace(/`/g, "");
    while (slice.endsWith("\\")) {
      slice = slice.slice(0, -1);
    }
  }
  const out = `${slice}${ellipsis}`;
  return out.length <= budget ? out : out.slice(0, budget);
}

function lastUnescapedBacktick(value: string): number {
  for (let index = value.length - 1; index >= 0; index--) {
    if (value[index] !== "`") {
      continue;
    }
    let slashes = 0;
    for (let previous = index - 1; previous >= 0 && value[previous] === "\\"; previous--) {
      slashes++;
    }
    if (slashes % 2 === 0) {
      return index;
    }
  }
  return -1;
}

function unescapedBackticks(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "\\") {
      index++;
      continue;
    }
    if (value[index] === "`") {
      count++;
    }
  }
  return count;
}
