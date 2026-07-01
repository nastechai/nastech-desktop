import { describe, expect, it, vi } from "vitest";
import { join } from "path";
import { mkdirSync, writeFileSync } from "fs";

const { TEST_HOME, TEST_REPO } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require("os");
  const home = path.join(os.tmpdir(), `nastech-skill-content-${Date.now()}`);
  return {
    TEST_HOME: home,
    TEST_REPO: path.join(home, "nastech-agent"),
  };
});

vi.mock("../src/main/installer", () => ({
  NASTECH_HOME: TEST_HOME,
  NASTECH_REPO: TEST_REPO,
  NASTECH_PYTHON: "python",
  nastechCliArgs: (args: string[] = []) => args,
  getEnhancedPath: () => "",
}));

import { getSkillContent } from "../src/main/skills";

function writeSkill(root: string, content: string): string {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "SKILL.md"), content);
  return root;
}

describe("getSkillContent path validation", () => {
  it("allows default-profile installed skills", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "skills", "productivity", "planner"),
      "default skill",
    );

    expect(getSkillContent(skillPath)).toBe("default skill");
  });

  it("allows named-profile installed skills", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "profiles", "work_1-prod", "skills", "ops", "deploy"),
      "profile skill",
    );

    expect(getSkillContent(skillPath)).toBe("profile skill");
  });

  it("allows bundled skills from the nastech-agent repo", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "nastech-agent", "skills", "writing", "brief"),
      "bundled skill",
    );

    expect(getSkillContent(skillPath)).toBe("bundled skill");
  });

  it("blocks sibling directory prefix tricks", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "skills-evil", "productivity", "planner"),
      "not allowed",
    );

    expect(getSkillContent(skillPath)).toBe("");
  });

  it("blocks invalid profile names", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "profiles", "-bad", "skills", "ops", "deploy"),
      "not allowed",
    );

    expect(getSkillContent(skillPath)).toBe("");
  });

  it("blocks arbitrary absolute paths outside Nastech roots", () => {
    const skillPath = writeSkill(
      join(TEST_HOME, "..", `outside-${Date.now()}`, "skill"),
      "not allowed",
    );

    expect(getSkillContent(skillPath)).toBe("");
  });
});
