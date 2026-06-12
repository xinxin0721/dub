import * as path from "path";
import * as fs from "fs";
import {
  deepMerge,
  resolveManifest,
  applyEnvironment,
  validateManifest,
  parseArgs,
  ManifestError,
} from "../generate-manifest";

const FIXTURES = path.resolve(__dirname, "fixtures");
const fixture = (name: string) => path.join(FIXTURES, name);

// ---------------------------------------------------------------------------
// deepMerge
// ---------------------------------------------------------------------------

describe("deepMerge", () => {
  it("merges plain objects recursively", () => {
    const base = { a: { b: 1, c: 2 }, d: 3 };
    const override = { a: { c: 99, e: 5 }, f: 6 };
    const result = deepMerge(base, override);
    expect(result).toEqual({ a: { b: 1, c: 99, e: 5 }, d: 3, f: 6 });
  });

  it("replaces arrays instead of merging them", () => {
    const base = { items: [1, 2, 3] };
    const override = { items: [4, 5] };
    const result = deepMerge(base, override);
    expect(result.items).toEqual([4, 5]);
  });

  it("override replaces primitive values", () => {
    const base = { name: "old", version: "1.0" };
    const override = { name: "new" };
    const result = deepMerge(base, override);
    expect(result).toEqual({ name: "new", version: "1.0" });
  });

  it("handles null values in override", () => {
    const base = { a: { b: 1 } };
    const override = { a: null };
    const result = deepMerge(base, override as any);
    expect(result.a).toBeNull();
  });

  it("does not mutate base or override", () => {
    const base = { a: { b: 1 } };
    const override = { a: { c: 2 } };
    const baseCopy = JSON.parse(JSON.stringify(base));
    const overrideCopy = JSON.parse(JSON.stringify(override));
    deepMerge(base, override);
    expect(base).toEqual(baseCopy);
    expect(override).toEqual(overrideCopy);
  });

  it("handles empty override", () => {
    const base = { a: 1, b: 2 };
    const result = deepMerge(base, {});
    expect(result).toEqual({ a: 1, b: 2 });
  });

  it("handles deeply nested objects", () => {
    const base = { a: { b: { c: { d: 1 } } } };
    const override = { a: { b: { c: { e: 2 } } } };
    const result = deepMerge(base, override);
    expect(result).toEqual({ a: { b: { c: { d: 1, e: 2 } } } });
  });
});

// ---------------------------------------------------------------------------
// resolveManifest
// ---------------------------------------------------------------------------

describe("resolveManifest", () => {
  it("loads a simple manifest without extends", () => {
    const result = resolveManifest(fixture("base-manifest.json"));
    expect(result.id).toBe("test.app");
    expect(result.name).toBe("Test App");
    expect(result.extends).toBeUndefined();
  });

  it("resolves a single-level extends chain", () => {
    const result = resolveManifest(fixture("child-manifest.json"));
    // Child overrides name but inherits everything else from base
    expect(result.name).toBe("Child App");
    expect(result.id).toBe("test.app");
    expect(result.version).toBe("1.0.0");
    expect(result.extends).toBeUndefined();
  });

  it("resolves a multi-level extends chain", () => {
    const result = resolveManifest(fixture("deep-child-manifest.json"));
    // deep-child overrides version, child overrides name, base provides rest
    expect(result.version).toBe("2.0.0");
    expect(result.name).toBe("Child App");
    expect(result.id).toBe("test.app");
    expect(result.extends).toBeUndefined();
  });

  it("throws ManifestError for missing file", () => {
    expect(() => resolveManifest(fixture("nonexistent.json"))).toThrow(
      ManifestError,
    );
    try {
      resolveManifest(fixture("nonexistent.json"));
    } catch (err) {
      expect(err).toBeInstanceOf(ManifestError);
      expect((err as ManifestError).field).toBe("--input");
    }
  });

  it("throws ManifestError for missing extends target", () => {
    // Create a temp manifest that extends a nonexistent file
    const tempPath = path.join(FIXTURES, "temp-missing-extends.json");
    fs.writeFileSync(
      tempPath,
      JSON.stringify({ extends: "does-not-exist.json" }),
    );
    try {
      expect(() => resolveManifest(tempPath)).toThrow(ManifestError);
      try {
        resolveManifest(tempPath);
      } catch (err) {
        expect(err).toBeInstanceOf(ManifestError);
        expect((err as ManifestError).field).toBe("extends");
      }
    } finally {
      fs.unlinkSync(tempPath);
    }
  });

  it("throws ManifestError for circular extends", () => {
    expect(() => resolveManifest(fixture("circular-a.json"))).toThrow(
      ManifestError,
    );
    try {
      resolveManifest(fixture("circular-a.json"));
    } catch (err) {
      expect(err).toBeInstanceOf(ManifestError);
      expect((err as ManifestError).message).toMatch(/circular/i);
    }
  });

  it("throws ManifestError for invalid JSON", () => {
    const tempPath = path.join(FIXTURES, "temp-invalid.json");
    fs.writeFileSync(tempPath, "{ not valid json }");
    try {
      expect(() => resolveManifest(tempPath)).toThrow(ManifestError);
    } finally {
      fs.unlinkSync(tempPath);
    }
  });
});

// ---------------------------------------------------------------------------
// applyEnvironment
// ---------------------------------------------------------------------------

describe("applyEnvironment", () => {
  const baseManifest = {
    id: "test.app",
    name: "Test",
    allowed_redirect_uris: ["https://old.example.com/callback"],
    ui_extension: {
      content_security_policy: {
        "connect-src": ["https://old-api.example.com"],
        purpose: "",
      },
    },
  };

  it("applies production URLs", () => {
    const result = applyEnvironment(baseManifest, "production");
    expect(result.allowed_redirect_uris).toEqual([
      "https://app.dub.co/api/stripe/integration/callback",
    ]);
    const csp = (result.ui_extension as any).content_security_policy;
    expect(csp["connect-src"]).toEqual([
      "https://api.dub.co/oauth/",
      "https://api.dub.co/stripe/integration",
    ]);
  });

  it("applies preview URLs", () => {
    const result = applyEnvironment(baseManifest, "preview");
    expect(result.allowed_redirect_uris).toEqual([
      "https://preview.dub.co/api/stripe/integration/callback",
    ]);
    const csp = (result.ui_extension as any).content_security_policy;
    expect(csp["connect-src"]).toEqual([
      "https://api.dub.co/oauth/",
      "https://api.dub.co/stripe/integration",
    ]);
  });

  it("does not mutate the input manifest", () => {
    const input = JSON.parse(JSON.stringify(baseManifest));
    applyEnvironment(input, "production");
    expect(input).toEqual(baseManifest);
  });

  it("preserves other manifest fields", () => {
    const result = applyEnvironment(baseManifest, "production");
    expect(result.id).toBe("test.app");
    expect(result.name).toBe("Test");
  });

  it("preserves CSP purpose field", () => {
    const result = applyEnvironment(baseManifest, "production");
    const csp = (result.ui_extension as any).content_security_policy;
    expect(csp.purpose).toBe("");
  });

  it("creates ui_extension and CSP if they do not exist", () => {
    const minimal = { id: "minimal" };
    const result = applyEnvironment(minimal, "production");
    expect(result.allowed_redirect_uris).toEqual([
      "https://app.dub.co/api/stripe/integration/callback",
    ]);
    const csp = (result.ui_extension as any).content_security_policy;
    expect(csp["connect-src"]).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// validateManifest
// ---------------------------------------------------------------------------

describe("validateManifest", () => {
  it("returns no errors for a valid manifest", () => {
    const manifest = {
      allowed_redirect_uris: ["https://app.example.com/callback"],
      ui_extension: {
        content_security_policy: {
          "connect-src": ["https://api.example.com/v1"],
          purpose: "",
        },
      },
    };
    expect(validateManifest(manifest)).toEqual([]);
  });

  it("detects empty string in allowed_redirect_uris", () => {
    const manifest = {
      allowed_redirect_uris: [""],
      ui_extension: {
        content_security_policy: {
          "connect-src": ["https://api.example.com/v1"],
          purpose: "",
        },
      },
    };
    const errors = validateManifest(manifest);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe("allowed_redirect_uris[0]");
  });

  it("detects blank (whitespace-only) URL in connect-src", () => {
    const manifest = {
      allowed_redirect_uris: ["https://app.example.com/callback"],
      ui_extension: {
        content_security_policy: {
          "connect-src": ["https://api.example.com/v1", "   "],
          purpose: "",
        },
      },
    };
    const errors = validateManifest(manifest);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe(
      "ui_extension.content_security_policy.connect-src[1]",
    );
  });

  it("reports all errors at once", () => {
    const manifest = {
      allowed_redirect_uris: ["", "https://valid.com", ""],
      ui_extension: {
        content_security_policy: {
          "connect-src": ["", "https://valid.com"],
          purpose: "",
        },
      },
    };
    const errors = validateManifest(manifest);
    expect(errors).toHaveLength(3);
    expect(errors[0].path).toBe("allowed_redirect_uris[0]");
    expect(errors[1].path).toBe("allowed_redirect_uris[2]");
    expect(errors[2].path).toBe(
      "ui_extension.content_security_policy.connect-src[0]",
    );
  });

  it("returns no errors when URL arrays are absent", () => {
    const manifest = { id: "test" };
    expect(validateManifest(manifest)).toEqual([]);
  });

  it("validates the blank-url fixture", () => {
    const manifest = JSON.parse(
      fs.readFileSync(fixture("blank-url-manifest.json"), "utf-8"),
    );
    const errors = validateManifest(manifest);
    expect(errors).toHaveLength(2);
    expect(errors[0].path).toBe("allowed_redirect_uris[0]");
    expect(errors[1].path).toBe(
      "ui_extension.content_security_policy.connect-src[1]",
    );
  });
});

// ---------------------------------------------------------------------------
// parseArgs
// ---------------------------------------------------------------------------

describe("parseArgs", () => {
  it("parses --env and -e", () => {
    expect(parseArgs(["--env", "production"]).env).toBe("production");
    expect(parseArgs(["-e", "preview"]).env).toBe("preview");
  });

  it("parses --input and -i", () => {
    expect(parseArgs(["--input", "custom.json"]).input).toBe("custom.json");
    expect(parseArgs(["-i", "dev.json"]).input).toBe("dev.json");
  });

  it("parses --output and -o", () => {
    expect(parseArgs(["--output", "dist/out.json"]).output).toBe(
      "dist/out.json",
    );
    expect(parseArgs(["-o", "out.json"]).output).toBe("out.json");
  });

  it("defaults input to stripe-app.json", () => {
    expect(parseArgs([]).input).toBe("stripe-app.json");
  });

  it("returns undefined for optional args", () => {
    const args = parseArgs([]);
    expect(args.env).toBeUndefined();
    expect(args.output).toBeUndefined();
  });

  it("parses all args together", () => {
    const args = parseArgs([
      "-e",
      "preview",
      "-i",
      "dev.json",
      "-o",
      "out.json",
    ]);
    expect(args.env).toBe("preview");
    expect(args.input).toBe("dev.json");
    expect(args.output).toBe("out.json");
  });
});

// ---------------------------------------------------------------------------
// Integration: resolveManifest + applyEnvironment + validateManifest
// ---------------------------------------------------------------------------

describe("integration: full pipeline", () => {
  it("resolves child manifest and applies production env", () => {
    const manifest = resolveManifest(fixture("child-manifest.json"));
    const result = applyEnvironment(manifest, "production");
    expect(result.name).toBe("Child App");
    expect(result.allowed_redirect_uris).toEqual([
      "https://app.dub.co/api/stripe/integration/callback",
    ]);
    const errors = validateManifest(result);
    expect(errors).toEqual([]);
  });

  it("resolves deep child manifest and applies preview env", () => {
    const manifest = resolveManifest(fixture("deep-child-manifest.json"));
    const result = applyEnvironment(manifest, "preview");
    expect(result.version).toBe("2.0.0");
    expect(result.name).toBe("Child App");
    expect(result.allowed_redirect_uris).toEqual([
      "https://preview.dub.co/api/stripe/integration/callback",
    ]);
    const errors = validateManifest(result);
    expect(errors).toEqual([]);
  });

  it("output does not contain extends field", () => {
    const manifest = resolveManifest(fixture("child-manifest.json"));
    expect(manifest.extends).toBeUndefined();
    const result = applyEnvironment(manifest, "production");
    expect(result.extends).toBeUndefined();
  });
});
