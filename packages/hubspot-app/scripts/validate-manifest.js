import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const ENVIRONMENTS = {
  production: "app.dub.co",
  preview: "preview.dub.co",
};

function extractHost(url) {
  return new URL(url).host;
}

/**
 * Validate that a manifest directory has consistent domains
 * (no cross-environment mixing between OAuth callbacks and webhook target).
 * Returns { ok, errors }.
 */
export function validateEnvironment(env) {
  const errors = [];
  const dir = resolve(ROOT, "manifests", env);
  const expectedDomain = ENVIRONMENTS[env];

  if (!expectedDomain) {
    return { ok: false, errors: [`Unknown environment: "${env}"`] };
  }

  const appPath = resolve(dir, "app-hsmeta.json");
  const webhooksPath = resolve(dir, "webhooks-hsmeta.json");

  if (!existsSync(appPath)) {
    errors.push(`Missing ${appPath}`);
  }
  if (!existsSync(webhooksPath)) {
    errors.push(`Missing ${webhooksPath}`);
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const app = JSON.parse(readFileSync(appPath, "utf-8"));
  const webhooks = JSON.parse(readFileSync(webhooksPath, "utf-8"));

  // Validate OAuth redirect URLs
  const redirectUrls = app.config?.auth?.redirectUrls ?? [];
  if (redirectUrls.length === 0) {
    errors.push(`[${env}] app-hsmeta.json: no redirectUrls defined`);
  }

  for (const url of redirectUrls) {
    const host = extractHost(url);
    if (host !== expectedDomain) {
      errors.push(
        `[${env}] app-hsmeta.json: redirectUrl "${url}" has domain "${host}", expected "${expectedDomain}"`,
      );
    }
  }

  // Validate webhook target URL
  const targetUrl = webhooks.config?.settings?.targetUrl;
  if (!targetUrl) {
    errors.push(`[${env}] webhooks-hsmeta.json: no targetUrl defined`);
  } else {
    const host = extractHost(targetUrl);
    if (host !== expectedDomain) {
      errors.push(
        `[${env}] webhooks-hsmeta.json: targetUrl "${targetUrl}" has domain "${host}", expected "${expectedDomain}"`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

// CLI entry point
const args = process.argv.slice(2);
const envFlag = args.indexOf("--env");
const envs =
  envFlag !== -1 && args[envFlag + 1]
    ? [args[envFlag + 1]]
    : Object.keys(ENVIRONMENTS);

let failed = false;

for (const env of envs) {
  const { ok, errors } = validateEnvironment(env);
  if (ok) {
    console.log(`✓ ${env}: all domains consistent (${ENVIRONMENTS[env]})`);
  } else {
    failed = true;
    console.error(`✗ ${env}:`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
  }
}

if (failed) {
  process.exit(1);
}
