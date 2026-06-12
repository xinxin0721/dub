#!/usr/bin/env node

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const PRISMA_PKG = path.resolve(REPO_ROOT, "packages/prisma");
const SCHEMA_DIR = path.resolve(PRISMA_PKG, "schema");
const COMPOSE_FILE = path.resolve(WEB_ROOT, "docker-compose.yml");

// ── Docker Compose services to check ────────────────────────────────────────

const SERVICES = [
  { name: "ps-mysql", port: 3306, label: "MySQL 8.0" },
  { name: "planetscale-proxy", port: 3900, label: "PlanetScale HTTP Simulator" },
  { name: "mailhog", port: 1025, label: "MailHog SMTP" },
  { name: "mailhog", port: 8025, label: "MailHog Web UI" },
];

// ── Helpers ─────────────────────────────────────────────────────────────────

const PASS = "\x1b[32m✔\x1b[0m";
const FAIL = "\x1b[31m✘\x1b[0m";
const WARN = "\x1b[33m!\x1b[0m";
const BOLD = (s) => `\x1b[1m${s}\x1b[0m`;
const DIM = (s) => `\x1b[2m${s}\x1b[0m`;

function checkPort(port, host = "127.0.0.1", timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeoutMs);
    socket.on("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

// ── Checks ──────────────────────────────────────────────────────────────────

const failures = [];

async function checkDockerServices() {
  console.log(BOLD("\n[1/3] Docker Compose Services"));
  console.log(DIM(`     compose file: ${COMPOSE_FILE}\n`));

  if (!fs.existsSync(COMPOSE_FILE)) {
    console.log(`  ${FAIL} docker-compose.yml not found at ${COMPOSE_FILE}`);
    failures.push("docker-compose.yml missing");
    return;
  }

  for (const svc of SERVICES) {
    const up = await checkPort(svc.port);
    if (up) {
      console.log(`  ${PASS} ${svc.label} ${DIM(`(${svc.name}:${svc.port})`)}`);
    } else {
      console.log(`  ${FAIL} ${svc.label} ${DIM(`(${svc.name}:${svc.port})`)} — port ${svc.port} unreachable`);
      failures.push(`service ${svc.name} port ${svc.port}`);
    }
  }

  if (failures.length > 0) {
    console.log(
      `\n  ${WARN} Fix: ${DIM(`cd apps/web && docker compose up -d`)}`,
    );
  }
}

async function checkPrismaSchema() {
  console.log(BOLD("\n[2/3] Prisma Schema Files"));
  console.log(DIM(`     schema dir: ${SCHEMA_DIR}\n`));

  if (!fs.existsSync(SCHEMA_DIR)) {
    console.log(`  ${FAIL} Schema directory not found: ${SCHEMA_DIR}`);
    failures.push(`schema directory missing: ${SCHEMA_DIR}`);
    return;
  }

  const mainSchema = path.join(SCHEMA_DIR, "schema.prisma");
  if (!fs.existsSync(mainSchema)) {
    console.log(`  ${FAIL} Main schema file missing: schema.prisma`);
    failures.push("schema.prisma missing");
  } else {
    console.log(`  ${PASS} schema.prisma ${DIM("(datasource + generator)")}`);
  }

  const allFiles = fs
    .readdirSync(SCHEMA_DIR)
    .filter((f) => f.endsWith(".prisma"));
  const modelFiles = allFiles.filter((f) => f !== "schema.prisma");

  if (modelFiles.length === 0) {
    console.log(`  ${FAIL} No model schema files found in ${SCHEMA_DIR}`);
    failures.push("no model .prisma files");
  } else {
    console.log(
      `  ${PASS} ${modelFiles.length} model schema files found ${DIM(`(${modelFiles.slice(0, 5).join(", ")}${modelFiles.length > 5 ? ", ..." : ""})`)}`,
    );
  }
}

async function checkPrismaGenerate() {
  console.log(BOLD("\n[3/3] Prisma Client Generation"));

  // Look for generated client in both possible locations (pnpm hoisting)
  const candidates = [
    path.join(REPO_ROOT, "node_modules", ".prisma", "client", "index.js"),
    path.join(PRISMA_PKG, "node_modules", ".prisma", "client", "index.js"),
  ];

  const generated = candidates.find((p) => fs.existsSync(p));

  if (generated) {
    const stat = fs.statSync(generated);
    const age = Date.now() - stat.mtimeMs;
    const ageStr =
      age < 60_000
        ? `${Math.round(age / 1000)}s ago`
        : age < 3_600_000
          ? `${Math.round(age / 60_000)}m ago`
          : `${Math.round(age / 3_600_000)}h ago`;
    console.log(
      `\n  ${PASS} Prisma client generated ${DIM(`(last: ${ageStr})`)}`,
    );
  } else {
    console.log(`\n  ${FAIL} Prisma client not generated`);
    failures.push("prisma client not generated");
  }

  if (!generated) {
    console.log(
      `\n  ${WARN} Fix: run one of the following from the repo root:`,
    );
    console.log(DIM(`       cd apps/web && pnpm prisma:generate`));
    console.log(DIM(`       pnpm --filter=@dub/prisma generate`));

    // Offer to run it
    if (process.stdin.isTTY) {
      const readline = await import("node:readline");
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      const answer = await new Promise((resolve) =>
        rl.question("\n  Run prisma:generate now? [Y/n] ", resolve),
      );
      rl.close();

      if (!answer || answer.toLowerCase() === "y") {
        console.log(DIM("\n  Running prisma generate...\n"));
        try {
          execSync("npx prisma generate --schema=./schema", {
            cwd: PRISMA_PKG,
            stdio: "inherit",
          });
          console.log(`\n  ${PASS} Prisma client generated successfully`);
          // Remove this failure since we fixed it
          const idx = failures.indexOf("prisma client not generated");
          if (idx !== -1) failures.splice(idx, 1);
        } catch {
          console.log(`\n  ${FAIL} prisma generate failed`);
        }
      }
    }
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

console.log(BOLD("\ndub db:doctor"));
console.log(DIM("Checking local development dependencies...\n"));

await checkDockerServices();
await checkPrismaSchema();
await checkPrismaGenerate();

// Summary
console.log(BOLD("\n─── Summary ───\n"));
if (failures.length === 0) {
  console.log(`${PASS} All checks passed. Local environment is ready.\n`);
} else {
  console.log(`${FAIL} ${failures.length} issue(s) found:\n`);
  for (const f of failures) {
    console.log(`   • ${f}`);
  }
  console.log();
}

process.exit(failures.length > 0 ? 1 : 0);
