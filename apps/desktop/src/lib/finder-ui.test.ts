import { describe, expect, it } from "vitest";
import { formatInstallLabel } from "./finder-ui";

describe("finder UI helpers", () => {
  it("labels an install by its last path segment", () => {
    expect(formatInstallLabel("/home/user/Steam/steamapps/common/Team Fortress 2")).toBe(
      "Team Fortress 2",
    );
    expect(formatInstallLabel("D:\\SteamLibrary\\steamapps\\common\\Team Fortress 2")).toBe(
      "Team Fortress 2",
    );
  });
});
