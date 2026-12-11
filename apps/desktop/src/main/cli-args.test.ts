// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCliArgs, validateInstanceName } from "./cli-args";

describe("parseCliArgs", () => {
  it("defaults to the hosted instance with no switches", () => {
    expect(parseCliArgs(["--allow-file-access-from-files"])).toEqual({
      args: {
        instance: null,
        serverUrl: null,
        migrateSession: true,
        dryRunMigrate: false,
        help: false,
      },
      errors: [],
    });
  });

  it("reads instance and server url", () => {
    const { args, errors } = parseCliArgs([
      "--instance=work",
      "--server-url=http://10.1.6.137:3100",
    ]);
    expect(errors).toEqual([]);
    expect(args.instance).toBe("work");
    expect(args.serverUrl).toBe("http://10.1.6.137:3100");
  });

  it("ignores unknown and valueless switches", () => {
    // Chromium injects dozens of its own switches; complaining about them
    // would make the flag unusable in a packaged build.
    const { args, errors } = parseCliArgs([
      "--user-data-dir=C:\\tmp",
      "--disable-gpu",
      "positional",
      "--instance=work",
    ]);
    expect(errors).toEqual([]);
    expect(args.instance).toBe("work");
  });

  it("keeps the last value when a switch repeats", () => {
    expect(parseCliArgs(["--instance=a", "--instance=b"]).args.instance).toBe("b");
  });

  it("records --no-migrate-session", () => {
    expect(parseCliArgs(["--no-migrate-session"]).args.migrateSession).toBe(
      false,
    );
  });

  it("records --help", () => {
    expect(parseCliArgs(["--help"]).args.help).toBe(true);
  });

  it("reports a path-traversal instance instead of accepting it", () => {
    // Silently dropping this would start the process in the shared default
    // profile — exactly the collision `--instance` exists to prevent.
    const { args, errors } = parseCliArgs(["--instance=../evil"]);
    expect(args.instance).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("--instance");
  });

  it("reports an empty server url", () => {
    const { args, errors } = parseCliArgs(["--server-url=   "]);
    expect(args.serverUrl).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("--server-url");
  });

  it("trims the server url", () => {
    expect(parseCliArgs(["--server-url= http://x:1 "]).args.serverUrl).toBe(
      "http://x:1",
    );
  });

  it("does not validate the server url shape here", () => {
    // URL validation belongs to normalizeHttpUrl, which the config loader
    // already runs; duplicating it would produce two different error texts.
    const { args, errors } = parseCliArgs(["--server-url=not-a-url"]);
    expect(errors).toEqual([]);
    expect(args.serverUrl).toBe("not-a-url");
  });
});

describe("validateInstanceName", () => {
  it("accepts letters, digits, dot, dash, underscore", () => {
    expect(validateInstanceName("work")).toBeNull();
    expect(validateInstanceName("work-2")).toBeNull();
    expect(validateInstanceName("10.1.6.137")).toBeNull();
    expect(validateInstanceName("a_b")).toBeNull();
  });

  it("rejects separators and traversal", () => {
    expect(validateInstanceName("a/b")).not.toBeNull();
    expect(validateInstanceName("a\\b")).not.toBeNull();
    expect(validateInstanceName("..")).not.toBeNull();
    expect(validateInstanceName(".hidden")).not.toBeNull();
    expect(validateInstanceName("a:b")).not.toBeNull();
  });

  it("rejects reserved Windows device names", () => {
    expect(validateInstanceName("CON")).not.toBeNull();
    expect(validateInstanceName("nul")).not.toBeNull();
    expect(validateInstanceName("COM1")).not.toBeNull();
  });

  it("rejects empty and overlong names", () => {
    expect(validateInstanceName("")).not.toBeNull();
    expect(validateInstanceName("a".repeat(65))).not.toBeNull();
  });
});
