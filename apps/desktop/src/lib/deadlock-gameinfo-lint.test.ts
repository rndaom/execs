import { describe, expect, it } from "vitest";
import { lintDeadlockGameinfo } from "./deadlock-gameinfo-lint";
import { blockingFindingsForFile } from "./files-ui";

const FILE = `"GameInfo"
{
	game	"Deadlock" // the "name" { shown
	FileSystem
	{
		SearchPaths
		{
			Game	citadel/addons
			Game	citadel
		}
	}
	ConVars
	{
		"rate"
		{
			"min"	"133120"
		}
		"r_example"	"0" [$WIN32]
	}
}
`;
const problems = (text: string) =>
  lintDeadlockGameinfo("gameinfo.gi", text).map(({ line, message }) => [line, message]);

describe("lintDeadlockGameinfo", () => {
  it("accepts a file Deadlock can read, whatever its line endings", () => {
    expect(problems(FILE)).toEqual([]);
    expect(problems(FILE.replaceAll("\n", "\r\n"))).toEqual([]);
    expect(problems(`\uFEFF${FILE}`)).toEqual([]);
  });

  it("points at the block whose brace is missing, not at the outermost one", () => {
    expect(problems(FILE.replace("[$WIN32]\n\t}", "[$WIN32]"))).toEqual([
      [12, "`ConVars` has no closing }."],
    ]);
    expect(problems(FILE.replace(/}\n$/, ""))).toEqual([[1, "`GameInfo` has no closing }."]]);
  });

  it("points at the brace that is one too many", () => {
    expect(problems(FILE.replace("[$WIN32]\n\t}", "[$WIN32]\n\t}\n\t}"))).toEqual([
      [20, "One } too many."],
    ]);
  });

  it("finds the line with an open quote", () => {
    const text = FILE.replace('"r_example"	"0"', '"r_example"	"0');
    const [finding, ...rest] = lintDeadlockGameinfo("gameinfo.gi", text);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ line: 18, col: 15, message: "This quote is never closed." });
    expect(text.slice(finding.from, finding.to)).toBe('"0 [$WIN32]');
  });

  it("finds a pasted convar without a value, which would shift every line after it", () => {
    expect(problems(FILE.replace('"r_example"	"0"', "r_first\n\t\tr_second 1"))).toEqual([
      [18, "`r_first` has no value."],
    ]);
  });

  it("wants the SearchPaths block, and not only in a comment", () => {
    expect(problems(FILE.replace("SearchPaths", "// SearchPaths\n\t\tPaths"))).toEqual([
      [1, "The `SearchPaths` block is missing."],
    ]);
    expect(problems("")).toEqual([[1, "The `SearchPaths` block is missing."]]);
  });

  it("holds back Save", () => {
    const findings = lintDeadlockGameinfo("gameinfo.gi", "");
    expect(blockingFindingsForFile(findings, "gameinfo.gi")).toHaveLength(1);
  });
});
