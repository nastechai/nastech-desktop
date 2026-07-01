import { execFileSync } from "child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/main/locale", () => ({
  getAppLocale: () => "en",
}));

import {
  buildRemoteNastechCmd,
  sshSetConfigValue,
  buildGatewayStartCommand,
  buildGatewayStopCommand,
  buildGatewayStatusCommand,
  parseNastechProfileListOutput,
  selectSshProfiles,
} from "../src/main/ssh-remote";
import type { SshProfileInfo } from "../src/main/ssh-remote";
import type { SshConfig } from "../src/main/ssh-tunnel";

function profile(
  name: string,
  overrides: Partial<SshProfileInfo> = {},
): SshProfileInfo {
  return {
    name,
    path: name === "default" ? "~/.nastech" : `~/.nastech/profiles/${name}`,
    isDefault: name === "default",
    isActive: name === "default",
    model: "",
    provider: "auto",
    hasEnv: false,
    hasSoul: false,
    skillCount: 0,
    gatewayRunning: false,
    ...overrides,
  };
}

/** The `then` clause of the leading `if` — the systemd-managed branch. */
function systemdBranch(command: string): string {
  return command.slice(command.indexOf("then"), command.indexOf("else"));
}

const sshConfig: SshConfig = {
  host: "example.test",
  port: 22,
  username: "nastech",
  keyPath: "",
  remotePort: 8642,
  localPort: 18642,
};

function runWithNastechShim(command: string): Buffer {
  const home = mkdtempSync(join(tmpdir(), "nastech-ssh-cmd-home-"));
  // Install the shim at a path buildRemoteNastechCmd PROBES BY ABSOLUTE PATH
  // ($HOME/.local/bin/nastech), not just on PATH. The command runs under
  // `bash -lc` (a login shell), which re-sources /etc/profile and RESETS PATH —
  // so a shim reachable only via a prepended PATH entry is dropped, and the
  // final `command -v nastech` fallback then finds either nothing (clean CI
  // container → the test fails) or a real host nastech (dev box → the test
  // passes for the wrong reason). Placing the shim at the probed absolute
  // location makes the `[ -x $HOME/.local/bin/nastech ]` branch fire first,
  // independent of login-shell PATH behavior and of whether a real nastech
  // exists on the host. PATH is still prepended as belt-and-suspenders.
  const localBin = join(home, ".local", "bin");
  mkdirSync(localBin, { recursive: true });
  const nastech = join(localBin, "nastech");
  writeFileSync(
    nastech,
    [
      "#!/usr/bin/env bash",
      'if [ "$1" = "doctor" ]; then',
      '  printf "doctor stderr preserved\\\\n" >&2',
      "  exit 0",
      "fi",
      'printf "%s\\\\0" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(nastech, 0o755);
  return execFileSync("bash", ["-lc", command], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${localBin}:${process.env.PATH || ""}`,
    },
  });
}

function parseNulArgs(output: Buffer): string[] {
  const parts = output.toString("utf8").split("\0");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

describe("ssh remote config writes", () => {
  it.each([
    ["quote", 'bad"value'],
    ["backslash", "bad\\value"],
    ["newline", "bad\nvalue"],
    ["carriage return", "bad\rvalue"],
  ])(
    "rejects YAML-breaking %s values before remote writes",
    async (_name, value) => {
      await expect(
        sshSetConfigValue(sshConfig, "base_url", value),
      ).rejects.toThrow("Config value contains illegal characters");
    },
  );
});

describe("ssh Nastech command quoting", () => {
  it("shell-quotes the whole sh script without dropping per-argument quoting", () => {
    const command = buildRemoteNastechCmd([
      "kanban",
      "create",
      "My task title",
      "--triage",
      "--json",
    ]);

    expect(command).not.toContain(
      "sh -c '[ -x $HOME/nastech-agent/.venv/bin/nastech ] && exec $HOME/nastech-agent/.venv/bin/nastech 'kanban' 'create'",
    );
    expect(command).toContain(
      `$HOME/nastech-agent/.venv/bin/nastech '"'"'kanban'"'"'`,
    );
  });

  it.each([
    [
      "multi-word title",
      ["kanban", "create", "My task title", "--triage", "--json"],
    ],
    [
      "multiline markdown body",
      [
        "kanban",
        "create",
        "My task title",
        "--body",
        "first line\n- bullet one\n- bullet two",
        "--triage",
        "--json",
      ],
    ],
    [
      "single quote in user input",
      ["kanban", "create", "User's task", "--json"],
    ],
  ])(
    "preserves %s",
    (_name, expectedArgs) => {
      const command = buildRemoteNastechCmd(expectedArgs);
      expect(parseNulArgs(runWithNastechShim(command))).toEqual(expectedArgs);
    },
    30000,
  );

  it("preserves existing extraShell redirects", () => {
    const output = runWithNastechShim(
      buildRemoteNastechCmd(["doctor"], " 2>&1"),
    ).toString("utf8");
    expect(output).toBe("doctor stderr preserved\n");
  }, 30000);
});

describe("ssh gateway commands (issue #285)", () => {
  it("detects a systemd nastech.service unit before acting", () => {
    for (const cmd of [
      buildGatewayStartCommand(),
      buildGatewayStopCommand(),
      buildGatewayStatusCommand(),
    ]) {
      expect(cmd).toContain("systemctl list-unit-files nastech.service");
      expect(cmd.indexOf("if ")).toBeLessThan(cmd.indexOf("else"));
    }
  });

  it("start prefers systemd, falling back to nohup only without a unit", () => {
    const cmd = buildGatewayStartCommand();
    expect(cmd).toContain("systemctl start nastech.service");
    expect(cmd).toContain("sudo -n systemctl start nastech.service");
    // The nohup fallback must live in the else branch — never alongside
    // systemd, where it would strand the unit in a restart crash-loop.
    expect(cmd).toContain("nohup nastech gateway start");
    expect(systemdBranch(cmd)).not.toContain("nohup");
  });

  it("stop routes through systemd, else nastech gateway stop", () => {
    const cmd = buildGatewayStopCommand();
    expect(cmd).toContain("systemctl stop nastech.service");
    expect(cmd).toContain("nastech gateway stop");
    expect(systemdBranch(cmd)).not.toContain("nastech gateway stop");
    expect(systemdBranch(cmd)).not.toContain("kill");
  });

  it("status reports the systemd unit state when managed", () => {
    const cmd = buildGatewayStatusCommand();
    expect(cmd).toContain("systemctl is-active nastech.service");
    expect(cmd).toContain("gateway.pid");
    expect(systemdBranch(cmd)).not.toContain("gateway.pid");
  });
});

describe("buildRemoteNastechCmd venv probe (issue #284)", () => {
  const cmd = buildRemoteNastechCmd(["--version"]);

  it("probes explicit remote launcher hooks before default install paths", () => {
    const configLauncher = "$HOME/.config/nastech-desktop/remote-nastech";
    const legacyLauncher = "$HOME/.nastech/desktop-remote-nastech";
    expect(cmd).toContain(configLauncher);
    expect(cmd).toContain(legacyLauncher);
    expect(cmd.indexOf(configLauncher)).toBeLessThan(
      cmd.indexOf("$HOME/nastech-agent/.venv/bin/nastech"),
    );
  });

  it("probes both .venv and venv for every install base", () => {
    for (const base of [
      "$HOME/nastech-agent",
      "$HOME/.nastech/nastech-agent",
      "/opt/nastech/nastech-agent",
    ]) {
      expect(cmd).toContain(`${base}/.venv/bin/nastech`);
      expect(cmd).toContain(`${base}/venv/bin/nastech`);
    }
  });

  it("probes ~/.local/bin where pip --user installs a wrapper", () => {
    expect(cmd).toContain("$HOME/.local/bin/nastech");
  });

  it("does not bake in deployment-specific managed runtime defaults", () => {
    expect(cmd).not.toContain("/projects/nastech-runtime");
    expect(cmd).not.toContain("sudo -n -u nastech");
  });

  it("does not probe the /usr/local/bin sudo-wrapper it deliberately bypasses", () => {
    expect(cmd).not.toContain("/usr/local/bin/nastech");
  });

  it("still falls back to bare nastech on PATH", () => {
    expect(cmd).toContain("command -v nastech");
  });
});

describe("parseNastechProfileListOutput", () => {
  it("parses the Nastech profile table used by managed SSH launchers", () => {
    const profiles = parseNastechProfileListOutput(`
 Profile              Model                        Gateway      Alias        Distribution
 ───────────────      ───────────────────────────  ───────────  ───────────  ────────────────────
 ◆default             gpt-5.5                      running      —            —
  biz-office          gpt-5.5                      running      biz-office   —
  finance-accounting  gpt-5.5                      stopped      finance-accounting —
  marketing           gpt-5.5                      running      marketing    —
`);

    expect(profiles.map((p) => p.name)).toEqual([
      "default",
      "biz-office",
      "finance-accounting",
      "marketing",
    ]);
    expect(profiles.find((p) => p.name === "default")?.isActive).toBe(true);
    expect(profiles.find((p) => p.name === "marketing")?.gatewayRunning).toBe(
      true,
    );
    expect(
      profiles.find((p) => p.name === "finance-accounting")?.gatewayRunning,
    ).toBe(false);
  });

  it("marks default active when the table has no active marker", () => {
    const profiles = parseNastechProfileListOutput(`
 Profile          Model       Gateway
 default          gpt-5.5     running
 marketing        gpt-5.5     stopped
`);

    expect(profiles.find((p) => p.name === "default")?.isActive).toBe(true);
    expect(profiles.find((p) => p.name === "marketing")?.isActive).toBe(false);
  });
});

describe("selectSshProfiles", () => {
  it("prefers the launcher runtime over an equal-length home-directory scan", () => {
    // Greptile P1: a managed install whose launcher reports the SAME profile
    // count as the SSH user's ~/.nastech scan must still surface the launcher's
    // live state (correct NASTECH_HOME, real gateway status), not the stale scan.
    const launcher = {
      present: true,
      profiles: [profile("default", { gatewayRunning: true, model: "gpt-5.5" })],
    };
    const scanned = [profile("default", { gatewayRunning: false })];

    const result = selectSshProfiles(launcher, scanned);

    expect(result).toBe(launcher.profiles);
    expect(result[0].gatewayRunning).toBe(true);
  });

  it("prefers the launcher even when the home-directory scan has more profiles", () => {
    const launcher = { present: true, profiles: [profile("default")] };
    const scanned = [profile("default"), profile("leftover-home-profile")];

    expect(selectSshProfiles(launcher, scanned)).toBe(launcher.profiles);
  });

  it("falls back to the filesystem scan when no launcher is configured", () => {
    // Without a launcher, launcher.profiles is empty and the richer scan wins.
    const launcher = { present: false, profiles: [] };
    const scanned = [profile("default"), profile("marketing")];

    expect(selectSshProfiles(launcher, scanned)).toBe(scanned);
  });

  it("falls back to the scan when a launcher exists but returns no profiles", () => {
    const launcher = { present: true, profiles: [] };
    const scanned = [profile("default")];

    expect(selectSshProfiles(launcher, scanned)).toBe(scanned);
  });

  it("returns launcher profiles when the scan is empty", () => {
    const launcher = { present: true, profiles: [profile("default")] };

    expect(selectSshProfiles(launcher, [])).toBe(launcher.profiles);
  });
});
