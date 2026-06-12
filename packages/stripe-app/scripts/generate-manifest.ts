import * as fs from "fs";
import * as path from "path";

// ---------------------------------------------------------------------------
// Environment configuration
// ---------------------------------------------------------------------------

type Environment = "production" | "preview";

const VALID_ENVS: readonly Environment[] = ["production", "preview"] as const;

interface EnvironmentConfig {
  allowedRedirectUris: string[];
  connectSrc: string[];
}

const ENV_CONFIG: Record<Environment, EnvironmentConfig> = {
  production: {
    allowedRedirectUris: [
      "https://app.dub.co/api/stripe/integration/callback",
    ],
    connectSrc: [
      "https://api.dub.co/oauth/",
      "https://api.dub.co/stripe/integration",
    ],
  },
  preview: {
    allowedRedirectUris: [
      "https://preview.dub.co/api/stripe/integration/callback",
    ],
    connectSrc: [
      "https://api.dub.co/oauth/",
      "https://api.dub.co/stripe/integration",
    ],
  },
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ManifestError extends Error {
  constructor(
    message: string,
    public field: string,
  ) {
    super(message);
    this.name = "ManifestError";
  }
}

// ---------------------------------------------------------------------------
// Deep merge
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  const result: Record<string, unknown> = { ...base };

  for (const key of Object.keys(override)) {
    const baseVal = result[key];
    const overrideVal = override[key];

    if (isPlainObject(baseVal) && isPlainObject(overrideVal)) {
      result[key] = deepMerge(baseVal, overrideVal);
    } else {
      result[key] = overrideVal;
    }
  }

  return result as T;
}

// ---------------------------------------------------------------------------
// Resolve manifest (extends chain)
// ---------------------------------------------------------------------------

export function resolveManifest(
  inputPath: string,
  seen: Set<string> = new Set(),
): Record<string, unknown> {
  const resolved = path.resolve(inputPath);

  if (!fs.existsSync(resolved)) {
    const field = seen.size === 0 ? "--input" : "extends";
    throw new ManifestError(
      `Base manifest file not found: ${inputPath}`,
      field,
    );
  }

  if (seen.has(resolved)) {
    throw new ManifestError(
      `Circular extends detected: ${inputPath}`,
      "extends",
    );
  }
  seen.add(resolved);

  let raw: string;
  try {
    raw = fs.readFileSync(resolved, "utf-8");
  } catch (err) {
    throw new ManifestError(
      `Failed to read manifest file: ${inputPath} (${(err as Error).message})`,
      seen.size === 1 ? "--input" : "extends",
    );
  }

  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    throw new ManifestError(
      `Invalid JSON in manifest file: ${inputPath} (${(err as Error).message})`,
      seen.size === 1 ? "--input" : "extends",
    );
  }

  if (typeof manifest.extends === "string") {
    const baseDir = path.dirname(resolved);
    const basePath = path.resolve(baseDir, manifest.extends);

    const base = resolveManifest(basePath, seen);

    // Remove extends from the override before merging
    const { extends: _, ...override } = manifest;
    manifest = deepMerge(base, override);
  }

  // Strip extends from final output even if no base was resolved
  delete manifest.extends;

  return manifest;
}

// ---------------------------------------------------------------------------
// Apply environment
// ---------------------------------------------------------------------------

export function applyEnvironment(
  manifest: Record<string, unknown>,
  env: Environment,
): Record<string, unknown> {
  const config = ENV_CONFIG[env];
  const result = { ...manifest };

  // Set allowed_redirect_uris
  result.allowed_redirect_uris = [...config.allowedRedirectUris];

  // Set CSP connect-src (deep copy to avoid mutating config)
  const uiExtension = isPlainObject(result.ui_extension)
    ? { ...(result.ui_extension as Record<string, unknown>) }
    : {};
  const csp = isPlainObject(uiExtension.content_security_policy)
    ? { ...(uiExtension.content_security_policy as Record<string, unknown>) }
    : {};
  csp["connect-src"] = [...config.connectSrc];
  uiExtension.content_security_policy = csp;
  result.ui_extension = uiExtension;

  return result;
}

// ---------------------------------------------------------------------------
// Validate manifest
// ---------------------------------------------------------------------------

interface ValidationError {
  path: string;
  message: string;
}

export function validateManifest(
  manifest: Record<string, unknown>,
): ValidationError[] {
  const errors: ValidationError[] = [];

  // Check allowed_redirect_uris
  if (Array.isArray(manifest.allowed_redirect_uris)) {
    manifest.allowed_redirect_uris.forEach((uri: unknown, i: number) => {
      if (typeof uri === "string" && uri.trim() === "") {
        errors.push({
          path: `allowed_redirect_uris[${i}]`,
          message: "URL is empty or blank",
        });
      }
    });
  }

  // Check CSP connect-src
  const uiExtension = manifest.ui_extension as Record<string, unknown> | undefined;
  const csp = uiExtension?.content_security_policy as
    | Record<string, unknown>
    | undefined;

  if (csp && Array.isArray(csp["connect-src"])) {
    (csp["connect-src"] as unknown[]).forEach((src: unknown, i: number) => {
      if (typeof src === "string" && src.trim() === "") {
        errors.push({
          path: `ui_extension.content_security_policy.connect-src[${i}]`,
          message: "URL is empty or blank",
        });
      }
    });
  }

  return errors;
}

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

interface CliArgs {
  env: string | undefined;
  input: string;
  output: string | undefined;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    env: undefined,
    input: "stripe-app.json",
    output: undefined,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--env":
      case "-e":
        args.env = argv[++i];
        break;
      case "--input":
      case "-i":
        args.input = argv[++i];
        break;
      case "--output":
      case "-o":
        args.output = argv[++i];
        break;
      default:
        break;
    }
  }

  return args;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  // Validate env
  if (!args.env) {
    process.stderr.write(
      "Error: --env is required. Must be one of: production, preview\nField: --env\n",
    );
    process.exit(1);
  }

  if (!VALID_ENVS.includes(args.env as Environment)) {
    process.stderr.write(
      `Error: Invalid environment "${args.env}". Must be one of: ${VALID_ENVS.join(", ")}\nField: --env\n`,
    );
    process.exit(1);
  }

  const env = args.env as Environment;

  // Resolve manifest (parses extends chain)
  let manifest: Record<string, unknown>;
  try {
    manifest = resolveManifest(args.input);
  } catch (err) {
    if (err instanceof ManifestError) {
      process.stderr.write(`Error: ${err.message}\nField: ${err.field}\n`);
    } else {
      process.stderr.write(`Error: ${(err as Error).message}\n`);
    }
    process.exit(1);
  }

  // Apply environment-specific values
  manifest = applyEnvironment(manifest, env);

  // Validate the final manifest
  const errors = validateManifest(manifest);
  if (errors.length > 0) {
    const lines = errors.map((e) => `  - ${e.path}: ${e.message}`);
    process.stderr.write(
      `Error: Manifest validation failed:\n${lines.join("\n")}\n`,
    );
    process.exit(1);
  }

  // Output
  const json = JSON.stringify(manifest, null, 2) + "\n";

  if (args.output) {
    const outputDir = path.dirname(args.output);
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }
    fs.writeFileSync(args.output, json, "utf-8");
    process.stderr.write(`Manifest written to ${args.output}\n`);
  } else {
    process.stdout.write(json);
  }
}

// Only run main() when executed directly (not during test imports)
if (require.main === module) {
  main();
}
