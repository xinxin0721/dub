#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const ENVS = {
  production: {
    apiHost: "https://api.dub.co",
    appHost: "https://app.dub.co",
  },
  preview: {
    apiHost: "https://api-staging.dub.co",
    appHost: "https://preview.dub.co",
  },
};

const PACKAGE_DIR = path.resolve(__dirname, "..");

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function parseArgs() {
  const args = process.argv.slice(2);
  const envIndex = args.indexOf("--env");
  if (envIndex === -1 || !args[envIndex + 1]) {
    fail(
      `missing or invalid --env argument. Valid values: ${Object.keys(ENVS).join(", ")}`,
    );
  }
  return args[envIndex + 1];
}

function resolveManifest(filePath) {
  if (!fs.existsSync(filePath)) {
    fail(`base manifest not found: ${filePath}`);
  }

  const raw = JSON.parse(fs.readFileSync(filePath, "utf-8"));

  if (raw.extends) {
    const basePath = path.resolve(path.dirname(filePath), raw.extends);
    const base = resolveManifest(basePath);
    const { extends: _, ...overrides } = raw;
    return { ...base, ...overrides };
  }

  return raw;
}

function validateUrls(manifest) {
  const errors = [];

  const connectSrc =
    manifest.ui_extension?.content_security_policy?.["connect-src"];
  if (Array.isArray(connectSrc)) {
    connectSrc.forEach((url, i) => {
      if (!url || !url.trim()) {
        errors.push(
          `ui_extension.content_security_policy.connect-src[${i}] is blank`,
        );
      }
    });
  }

  const redirectUris = manifest.allowed_redirect_uris;
  if (Array.isArray(redirectUris)) {
    redirectUris.forEach((url, i) => {
      if (!url || !url.trim()) {
        errors.push(`allowed_redirect_uris[${i}] is blank`);
      }
    });
  }

  if (errors.length > 0) {
    fail(`generated manifest contains blank URLs:\n  ${errors.join("\n  ")}`);
  }
}

function generate(env) {
  const config = ENVS[env];
  const basePath = path.join(PACKAGE_DIR, "stripe-app.json");
  const manifest = resolveManifest(basePath);

  // Set CSP connect-src
  manifest.ui_extension.content_security_policy["connect-src"] = [
    `${config.apiHost}/oauth/`,
    `${config.apiHost}/stripe/integration`,
  ];

  // Set OAuth redirect URIs
  manifest.allowed_redirect_uris = [
    `${config.appHost}/api/stripe/integration/callback`,
  ];

  validateUrls(manifest);

  return manifest;
}

// Main
const env = parseArgs();

if (!ENVS[env]) {
  fail(
    `invalid environment "${env}". Valid values: ${Object.keys(ENVS).join(", ")}`,
  );
}

const manifest = generate(env);
const outPath = path.join(PACKAGE_DIR, `stripe-app.${env}.generated.json`);
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`wrote ${path.relative(process.cwd(), outPath)}`);
