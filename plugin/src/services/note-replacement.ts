import { createHash } from "node:crypto";
import type { ReplaceTextArgs, ReplaceTextResult } from "../../../src/tool-schemas";

export function planReplacement(content: string, args: ReplaceTextArgs): ReplaceTextResult {
  const { path, search, replacement, previewToken } = args;
  const token = createHash("sha256")
    .update(JSON.stringify([path, search, replacement, content]))
    .digest("hex");
  if (previewToken && token !== previewToken) {
    throw new Error("The note or edit changed. Preview again before applying.");
  }

  const matches: ReplaceTextResult["matches"] = [];
  let count = 0;
  let offset = 0;
  let line = 1;
  const searchBreaks = search.split("\n").length - 1;
  let index = content.indexOf(search);
  while (index !== -1) {
    const next = content.indexOf(search, index + search.length);
    if (matches.length < 20) {
      line += content.slice(offset, index).split("\n").length - 1;
      const start = Math.max(index - 40, offset);
      const end = index + search.length;
      const prefix = content.slice(start, index);
      const suffix = content.slice(end, next < 0 ? end + 40 : Math.min(next, end + 40));
      matches.push({
        line,
        before: prefix + search.slice(0, 200) + suffix,
        after: prefix + replacement.slice(0, 200) + suffix,
      });
    }
    count++;
    offset = index + search.length;
    if (matches.length < 20) line += searchBreaks;
    index = next;
  }
  const result: ReplaceTextResult = { path, applied: false, count, matches };
  if (count && search !== replacement && !previewToken) result.previewToken = token;
  return result;
}
