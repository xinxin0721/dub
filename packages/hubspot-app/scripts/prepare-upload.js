import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateEnvironment } from "./validate-manifest.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

const VALID_ENVS = ["production", "preview"];

function usage() {
  console.error("Usage: node scripts/prepare-upload.js --env <production|preview>");
  process.exit(1);
}

// Parse --env argument
const args = process.argv.slice(2);
const envFlag = args.indexOf("--env");
if (envFlag === -1 || !args[envFlag + 1]) {
  usage();
}
const env = args[envFlag + 1];
if (!VALID_ENVS.includes(env)) {
  console.error(`Invalid environment: "${env}". Must be one of: ${VALID_ENVS.join(", ")}`);
  process.exit(1);
}

// Validate before copying
const { ok, errors } = validateEnvironment(env);
if (!ok) {
  console.error(`Validation failed for "${env}":`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

// Copy manifest files to HubSpot CLI canonical paths
const copies = [
  {
    from: resolve(ROOT, "manifests", env, "app-hsmeta.json"),
    to: resolve(ROOT, "src", "app", "app-hsmeta.json"),
  },
  {
    from: resolve(ROOT, "manifests", env, "webhooks-hsmeta.json"),
    to: resolve(ROOT, "src", "app", "webhooks", "webhooks-hsmeta.json"),
  },
];

for (const { from, to } of copies) {
  if (!existsSync(from)) {
    console.error(`Source file not found: ${from}`);
    process.exit(1);
  }
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log(`  ${from.replace(ROOT + "/", "")} → ${to.replace(ROOT + "/", "")}`);
}

console.log(`\n✓ Prepared "${env}" manifests. Next step:`);
console.log(`  pnpm hs project upload --account=<${env}-account-id>`);
