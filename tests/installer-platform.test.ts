import { describe, expect, it } from "vitest";
import { delimiter } from "path";
import {
  getEnhancedPath,
  nastechCliArgs,
  NASTECH_PYTHON,
  NASTECH_SCRIPT,
} from "../src/main/installer";

describe("installer platform wiring", () => {
  it("uses the platform path delimiter in the enhanced PATH", () => {
    const enhancedPath = getEnhancedPath();

    expect(enhancedPath).toContain(process.env.PATH || "");
    expect(enhancedPath.split(delimiter).length).toBeGreaterThan(1);
  });

  it("builds platform-specific Nastech CLI invocation args", () => {
    const args = nastechCliArgs(["--version"]);

    if (process.platform === "win32") {
      expect(args).toEqual(["-m", "nastech_cli.main", "--version"]);
      // Use `pythonw.exe` (Windows-subsystem) instead of `python.exe` so
      // child spawns don't flash a blank console window before
      // `windowsHide`/CREATE_NO_WINDOW takes effect — see issue #342.
      expect(NASTECH_PYTHON).toMatch(/venv[\\/]Scripts[\\/]pythonw\.exe$/);
      expect(NASTECH_SCRIPT).toMatch(/venv[\\/]Scripts[\\/]nastech\.exe$/);
      return;
    }

    expect(args).toEqual([NASTECH_SCRIPT, "--version"]);
    expect(NASTECH_PYTHON).toMatch(/venv[\\/]bin[\\/]python$/);
  });
});
