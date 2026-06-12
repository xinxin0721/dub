#!/usr/bin/env node

/**
 * manifest.js — HubSpot app config generator & cross-environment validator.
 *
 * Usage:
 *   node scripts/manifest.js prepare  <production|preview>   validate + copy to src/
 *   node scripts/manifest.js validate <production|preview>   validate only
 *   node scripts/manifest.js clean                           remove generated files from src/
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, rmSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

// ── Paths ────────────────────────────────────────────────────
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const SRC_DIR = join(ROOT, "src");
const CONFIG_DIR = join(ROOT, "config");

const VALID_ENVS = ["production", "preview"];

// ── Domain rules per environment ─────────────────────────────
const DOMAIN_RULES = {
  production: {
    allowedHosts: ["app.dub.co"],
    forbiddenHosts: ["preview.dub.co"],
    label: "Production",
  },
  preview: {
    allowedHosts: ["preview.dub.co"],
    forbiddenHosts: ["app.dub.co"],
    label: "Preview",
  },
};

// ── Helpers ──────────────────────────────────────────────────

function extractHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function loadJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf-8"));
}

// ── Core validation ──────────────────────────────────────────

function validateEnvironment(env, appConfig, webhooksConfig) {
  const rule = DOMAIN_RULES[env];
  const errors = [];

  // Collect all URLs from both configs
  const oauthUrls = appConfig?.config?.auth?.redirectUrls ?? [];
  const webhookUrl = webhooksConfig?.config?.settings?.targetUrl;

  const allUrls = [...oauthUrls];
  if (webhookUrl) allUrls.push(webhookUrl);

  // Rule 1: URL must be parseable
  for (const url of allUrls) {
    if (!extractHost(url)) {
      errors.push(`Invalid URL: ${url}`);
    }
  }

  // Rule 2: No forbidden hosts
  for (const url of allUrls) {
    const host = extractHost(url);
    if (host && rule.forbiddenHosts.includes(host)) {
      errors.push(
        `[${rule.label}] Forbidden host "${host}" found in URL: ${url}\n` +
          `  Allowed hosts for ${env}: ${rule.allowedHosts.join(", ")}`,
      );
    }
  }

  // Rule 3: All URL hosts must be in the allowed list
  for (const url of allUrls) {
    const host = extractHost(url);
    if (host && !rule.allowedHosts.includes(host)) {
      errors.push(
        `[${rule.label}] URL host "${host}" is not in the allowed list: ${rule.allowedHosts.join(", ")}`,
      );
    }
  }

  // Rule 4: Callback and webhook domains must match (same environment)
  const oauthHosts = oauthUrls.map(extractHost).filter(Boolean);
  const webhookHost = webhookUrl ? extractHost(webhookUrl) : null;

  if (webhookHost && oauthHosts.length > 0) {
    const mismatch = oauthHosts.some((h) => h !== webhookHost);
    if (mismatch) {
      errors.push(
        `[${rule.label}] Cross-environment contamination detected!\n` +
          `  Webhook targetUrl host: "${webhookHost}"\n` +
          `  OAuth callback host(s): ${[...new Set(oauthHosts)].join(", ")}\n` +
          `  All callback and webhook URLs must point to the same environment.`,
      );
    }
  }

  return errors;
}

// ── File operations ──────────────────────────────────────────

function copyConfigToSrc(env) {
  const envConfigDir = join(CONFIG_DIR, env);

  if (!existsSync(envConfigDir)) {
    console.error(`Error: Config directory not found: ${envConfigDir}`);
    process.exit(1);
  }

  const appSrc = join(SRC_DIR, "app");
  const appConfig = join(envConfigDir, "app");

  // Copy app-hsmeta.json
  const appMetaSrc = join(appSrc, "app-hsmeta.json");
  const appMetaConfig = join(appConfig, "app-hsmeta.json");
  if (existsSync(appMetaConfig)) {
    mkdirSync(appSrc, { recursive: true });
    cpSync(appMetaConfig, appMetaSrc, { force: true });
    console.log(`  app-hsmeta.json -> src/app/`);
  }

  // Copy webhooks-hsmeta.json
  const webhooksSrc = join(appSrc, "webhooks");
  const webhooksConfig = join(appConfig, "webhooks", "webhooks-hsmeta.json");
  if (existsSync(webhooksConfig)) {
    mkdirSync(webhooksSrc, { recursive: true });
    cpSync(webhooksConfig, join(webhooksSrc, "webhooks-hsmeta.json"), {
      force: true,
    });
    console.log(`  webhooks-hsmeta.json -> src/app/webhooks/`);
  }
}

function cleanGeneratedFiles() {
  const files = [
    join(SRC_DIR, "app", "app-hsmeta.json"),
    join(SRC_DIR, "app", "webhooks", "webhooks-hsmeta.json"),
  ];
  for (const f of files) {
    if (existsSync(f)) rmSync(f);
  }
}

// ── Commands ─────────────────────────────────────────────────

function prepare(env) {
  console.log(`\nPreparing ${env} configuration...\n`);

  const envConfigDir = join(CONFIG_DIR, env);
  const appMeta = loadJson(join(envConfigDir, "app", "app-hsmeta.json"));

  let webhooksMeta = null;
  const webhooksPath = join(
    envConfigDir,
    "app",
    "webhooks",
    "webhooks-hsmeta.json",
  );
  if (existsSync(webhooksPath)) {
    webhooksMeta = loadJson(webhooksPath);
  }

  // Validate
  const errors = validateEnvironment(env, appMeta, webhooksMeta);
  if (errors.length > 0) {
    console.error("Validation FAILED:\n");
    errors.forEach((e) => console.error(`  - ${e}\n`));
    process.exit(1);
  }

  console.log("All validation checks passed.\n");
  console.log("Copying configs to src/:");
  copyConfigToSrc(env);

  console.log(`\nReady. Run:\n`);
  console.log(`   pnpm hs project upload --account=<account-id>\n`);
}

function validate(env) {
  console.log(`\nValidating ${env} configuration...\n`);

  const envConfigDir = join(CONFIG_DIR, env);
  const appMeta = loadJson(join(envConfigDir, "app", "app-hsmeta.json"));

  let webhooksMeta = null;
  const webhooksPath = join(
    envConfigDir,
    "app",
    "webhooks",
    "webhooks-hsmeta.json",
  );
  if (existsSync(webhooksPath)) {
    webhooksMeta = loadJson(webhooksPath);
  }

  const errors = validateEnvironment(env, appMeta, webhooksMeta);
  if (errors.length > 0) {
    console.error("Validation FAILED:\n");
    errors.forEach((e) => console.error(`  - ${e}\n`));
    process.exit(1);
  }

  console.log("All validation checks passed.\n");

  // Print summary
  const oauthUrls = appMeta?.config?.auth?.redirectUrls ?? [];
  const webhookUrl =
    webhooksMeta?.config?.settings?.targetUrl ?? "(none)";

  console.log(`Environment : ${env}`);
  console.log(`Distribution: ${appMeta.config.distribution}`);
  console.log(`Auth type   : ${appMeta.config.auth.type}`);
  console.log(`OAuth URLs  :`);
  oauthUrls.forEach((u) => console.log(`  -> ${u}`));
  console.log(`Webhook URL : ${webhookUrl}`);
}

// ── CLI entry ────────────────────────────────────────────────
const [command, env] = process.argv.slice(2);

if (!command || (command !== "clean" && !VALID_ENVS.includes(env))) {
  console.log(`
Usage:
  node scripts/manifest.js prepare  <production|preview>
  node scripts/manifest.js validate <production|preview>
  node scripts/manifest.js clean

Commands:
  prepare   Validate config and copy to src/ for upload
  validate  Validate config without copying
  clean     Remove generated hsmeta files from src/
`);
  process.exit(command ? 1 : 0);
}

if (command === "clean") {
  cleanGeneratedFiles();
  console.log("Cleaned generated hsmeta files from src/");
  process.exit(0);
}

if (command === "prepare") prepare(env);
else if (command === "validate") validate(env);
else {
  console.error(`Unknown command: ${command}`);
  process.exit(1);
}
