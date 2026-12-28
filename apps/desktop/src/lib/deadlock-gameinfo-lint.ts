import type { CfgFinding } from "./files-ui";

type Place = { from: number; to: number; line: number; col: number };
type Block = Place & { key: string; indent: number };

const TOKEN = /\/\/.*|"(?:\\.|[^"\\])*"?|\[[^\]]*\]?|[{}]|(?:(?!\/\/)[^\s{}"])+/g;

const indentOf = (line: string) => {
  let width = 0;
  for (const char of line) {
    if (char === "\t") width += 4 - (width % 4);
    else if (char === " ") width += 1;
    else break;
  }
  return width;
};

/** What keeps Deadlock from reading `gameinfo.gi`: KeyValues text, not cfg commands. */
export function lintDeadlockGameinfo(path: string, text: string): CfgFinding[] {
  const findings: CfgFinding[] = [];
  const report = (ruleId: string, message: string, at: Place) =>
    findings.push({
      ruleId,
      tier: "block",
      message,
      file: path,
      line: at.line,
      col: at.col,
      from: at.from,
      to: at.to,
      category: "syntax",
      advisory: false,
    });

  const open: Block[] = [];
  let key: (Place & { text: string }) | null = null;
  // Where the braces stop matching the indentation is a better place to point at than the
  // outermost block, which is the one left over whichever brace is missing.
  let unclosed: Block | null = null;
  let extra: Place | null = null;
  let searchPaths = false;

  const noValue = () => {
    if (key) report("gameinfo-value", `\`${key.text}\` has no value.`, key);
    key = null;
  };

  let start = text.startsWith("\uFEFF") ? 1 : 0;
  let number = 0;
  for (const raw of text.slice(start).split("\n")) {
    number += 1;
    const line = raw.replace(/\r$/, "");
    const indent = indentOf(line);
    for (const match of line.matchAll(TOKEN)) {
      const token = match[0];
      const from = start + match.index;
      const at = { from, to: from + token.length, line: number, col: match.index + 1 };
      if (token.startsWith("//")) continue;
      if (token[0] === "[") {
        if (!token.endsWith("]")) report("gameinfo-condition", "This [ has no closing ].", at);
        continue;
      }
      if (token === "{") {
        const name = key?.text ?? "";
        if (key) searchPaths ||= name.toLowerCase() === "searchpaths";
        else report("gameinfo-block", "This { has no name before it.", at);
        open.push({ ...(key ?? at), key: name, indent });
        key = null;
        continue;
      }
      if (token === "}") {
        noValue();
        const block = open.pop();
        const alone = line.trimStart().startsWith("}");
        if (!block) {
          report("gameinfo-brace", "One } too many.", extra ?? at);
          return findings;
        }
        if (alone && indent < block.indent) unclosed ??= block;
        if (alone && indent > block.indent) extra ??= at;
        continue;
      }
      const quoted = token[0] === '"';
      if (quoted && !/^"(?:\\.|[^"\\])*"$/.test(token)) {
        report("gameinfo-quote", "This quote is never closed.", at);
        key = null;
        continue;
      }
      const value = quoted ? token.replace(/^"|"$/g, "") : token;
      if (key && key.line === number) key = null;
      else {
        noValue();
        key = { ...at, text: value };
      }
    }
    start += raw.length + 1;
  }
  noValue();

  const left = unclosed ?? open.at(-1);
  if (open.length > 0 && left) {
    report("gameinfo-brace", `\`${left.key || "{"}\` has no closing }.`, left);
  }
  if (!searchPaths) {
    report("gameinfo-search-paths", "The `SearchPaths` block is missing.", {
      from: 0,
      to: 0,
      line: 1,
      col: 1,
    });
  }
  return findings;
}
