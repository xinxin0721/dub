import { execSync } from "child_process";
import { createConnection } from "net";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";

// ── Types ──────────────────────────────────────────────────────────────────

interface ComposeService {
  name: string;
  image: string;
  ports: { host: number; container: number }[];
  dependsOn: string[];
}

interface CheckResult {
  label: string;
  status: "ok" | "fail" | "warn";
  message: string;
}

// ── Helpers ────────────────────────────────────────────────────────────────

const ROOT = resolve(__dirname, "..", "..", ".."); // repo root
const WEB_DIR = resolve(__dirname, ".."); // apps/web
const PRISMA_DIR = join(ROOT, "packages", "prisma");
const COMPOSE_PATH = join(WEB_DIR, "docker-compose.yml");

const SYMBOLS = { ok: "\u2714", fail: "\u2718", warn: "\u26a0" };
const C = {
  ok: (s: string) => `\x1b[32m${s}\x1b[0m`,
  fail: (s: string) => `\x1b[31m${s}\x1b[0m`,
  warn: (s: string) => `\x1b[33m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
};

function print(r: CheckResult) {
  const icon = C[r.status](SYMBOLS[r.status]);
  console.log(`  ${icon}  ${C.bold(r.label)}  ${r.message}`);
}

function tcpCheck(
  host: string,
  port: number,
  timeout = 2000,
): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const sock = createConnection({ host, port });
    sock.setTimeout(timeout);
    sock.once("connect", () => {
      sock.destroy();
      resolvePromise(true);
    });
    sock.once("timeout", () => {
      sock.destroy();
      resolvePromise(false);
    });
    sock.once("error", () => {
      sock.destroy();
      resolvePromise(false);
    });
  });
}

// ── 1. Parse docker-compose.yml (minimal, dependency-free) ─────────────────

function parseCompose(): ComposeService[] {
  if (!existsSync(COMPOSE_PATH)) {
    throw new Error(`docker-compose.yml not found at ${COMPOSE_PATH}`);
  }

  const raw = readFileSync(COMPOSE_PATH, "utf-8");
  const lines = raw.split("\n");

  const services: ComposeService[] = [];
  let currentService: ComposeService | null = null;
  let inServices = false;
  let inPorts = false;
  let inDependsOn = false;

  for (const line of lines) {
    const stripped = line.replace(/#.*$/, ""); // remove comments
    const indent = line.search(/\S/); // position of first non-whitespace

    // Detect top-level "services:" block
    if (/^services:\s*$/.test(stripped)) {
      inServices = true;
      continue;
    }

    // Top-level key other than services ends the services block
    if (indent === 0 && /^\S/.test(stripped) && inServices) {
      inServices = false;
      if (currentService) services.push(currentService);
      currentService = null;
      continue;
    }

    if (!inServices) continue;

    // Service name (2-space indent, key ending with ":")
    if (indent <= 2 && /^\s{1,2}\w[\w-]*:\s*$/.test(line)) {
      if (currentService) services.push(currentService);
      const name = stripped.trim().replace(/:$/, "");
      currentService = { name, image: "", ports: [], dependsOn: [] };
      inPorts = false;
      inDependsOn = false;
      continue;
    }

    if (!currentService) continue;

    // image field
    const imageMatch = stripped.match(/^\s+image:\s*["']?(.+?)["']?\s*$/);
    if (imageMatch) {
      currentService.image = imageMatch[1];
      inPorts = false;
      inDependsOn = false;
      continue;
    }

    // ports:
    if (/^\s+ports:\s*$/.test(stripped)) {
      inPorts = true;
      inDependsOn = false;
      continue;
    }

    // depends_on:
    if (/^\s+depends_on:\s*$/.test(stripped)) {
      inDependsOn = true;
      inPorts = false;
      continue;
    }

    // port entries like "- 3306:3306" or "- "1025:1025""
    if (inPorts) {
      const portMatch = stripped.match(/["']?(\d+):(\d+)["']?/);
      if (portMatch) {
        currentService.ports.push({
          host: Number(portMatch[1]),
          container: Number(portMatch[2]),
        });
      } else if (!/^\s*-/.test(stripped) && stripped.trim()) {
        inPorts = false;
      }
      continue;
    }

    // depends_on entries like "- ps-mysql"
    if (inDependsOn) {
      const depMatch = stripped.match(/^\s*-\s+["']?([\w-]+)["']?/);
      if (depMatch) {
        currentService.dependsOn.push(depMatch[1]);
      } else if (!/^\s*-/.test(stripped) && stripped.trim()) {
        inDependsOn = false;
      }
      continue;
    }
  }

  // Push last service
  if (currentService) services.push(currentService);

  return services;
}

// ── 2. Check Docker compose services ───────────────────────────────────────

async function checkDockerServices(
  services: ComposeService[],
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  for (const svc of services) {
    for (const { host } of svc.ports) {
      const alive = await tcpCheck("127.0.0.1", host);
      if (alive) {
        results.push({
          label: `service:${svc.name}`,
          status: "ok",
          message: `port ${host} is reachable`,
        });
      } else {
        results.push({
          label: `service:${svc.name}`,
          status: "fail",
          message: `port ${host} unreachable \u2014 run: ${C.dim("cd apps/web && docker compose up -d")}`,
        });
      }
    }

    if (svc.ports.length === 0) {
      results.push({
        label: `service:${svc.name}`,
        status: "warn",
        message: "no exposed ports in docker-compose.yml",
      });
    }
  }

  return results;
}

// ── 3. Check Prisma schema files ───────────────────────────────────────────

function checkPrismaSchemas(): CheckResult[] {
  const results: CheckResult[] = [];
  const schemaDir = join(PRISMA_DIR, "schema");

  // Schema directory
  if (!existsSync(schemaDir)) {
    results.push({
      label: "schema:directory",
      status: "fail",
      message: `schema directory missing: ${schemaDir}`,
    });
    return results;
  }

  // Main schema file
  const mainSchema = join(schemaDir, "schema.prisma");
  if (existsSync(mainSchema)) {
    results.push({
      label: "schema:schema.prisma",
      status: "ok",
      message: "found",
    });
  } else {
    results.push({
      label: "schema:schema.prisma",
      status: "fail",
      message: `missing at ${mainSchema}`,
    });
    return results;
  }

  // All other .prisma model files
  const files = readdirSync(schemaDir).filter((f) => f.endsWith(".prisma"));
  const otherFiles = files.filter((f) => f !== "schema.prisma");

  if (otherFiles.length > 0) {
    results.push({
      label: "schema:models",
      status: "ok",
      message: `${otherFiles.length} model file(s): ${otherFiles.join(", ")}`,
    });
  } else {
    results.push({
      label: "schema:models",
      status: "warn",
      message: "no additional model files (only schema.prisma)",
    });
  }

  // Verify datasource block in main schema
  const content = readFileSync(mainSchema, "utf-8");
  if (!content.includes("datasource db")) {
    results.push({
      label: "schema:datasource",
      status: "fail",
      message: "schema.prisma is missing a `datasource db` block",
    });
  } else {
    results.push({
      label: "schema:datasource",
      status: "ok",
      message: "datasource block present (MySQL)",
    });
  }

  return results;
}

// ── 4. Check Prisma client generation ──────────────────────────────────────

function checkPrismaClient(): CheckResult[] {
  const results: CheckResult[] = [];

  // Check if the generated client exists (monorepo hoisted or local)
  const candidates = [
    join(ROOT, "node_modules", ".prisma", "client", "index.js"),
    join(PRISMA_DIR, "node_modules", ".prisma", "client", "index.js"),
    join(ROOT, "node_modules", "@prisma", "client", ".prisma", "client", "index.js"),
  ];

  const clientGenerated = candidates.some((p) => existsSync(p));

  if (clientGenerated) {
    results.push({
      label: "prisma:client",
      status: "ok",
      message: "generated client found",
    });
  } else {
    results.push({
      label: "prisma:client",
      status: "fail",
      message: `not generated \u2014 run: ${C.dim("cd apps/web && pnpm prisma:generate")}`,
    });
  }

  // Check @prisma/client is installed
  const pkgCandidates = [
    join(ROOT, "node_modules", "@prisma", "client", "package.json"),
    join(PRISMA_DIR, "node_modules", "@prisma", "client", "package.json"),
  ];
  const pkgInstalled = pkgCandidates.some((p) => existsSync(p));

  if (pkgInstalled) {
    results.push({
      label: "prisma:package",
      status: "ok",
      message: "@prisma/client installed",
    });
  } else {
    results.push({
      label: "prisma:package",
      status: "fail",
      message: `@prisma/client not found \u2014 run: ${C.dim("pnpm install")}`,
    });
  }

  return results;
}

// ── 5. Try auto-generating Prisma client ───────────────────────────────────

function tryAutoGenerate(): boolean {
  console.log(
    `\n  ${C.dim("Attempting to run prisma generate automatically...")}\n`,
  );
  try {
    execSync("npx prisma generate --schema=./schema", {
      cwd: PRISMA_DIR,
      stdio: "pipe",
      timeout: 30_000,
    });
    console.log(
      `  ${C.ok(SYMBOLS.ok)}  ${C.bold("prisma generate")}  completed successfully\n`,
    );
    return true;
  } catch (err: any) {
    const firstLine = (err.stderr?.toString() || err.message || "").split("\n")[0];
    console.log(
      `  ${C.fail(SYMBOLS.fail)}  ${C.bold("prisma generate")}  failed: ${firstLine}`,
    );
    console.log(
      `  ${C.dim("Run manually:")} cd apps/web && pnpm prisma:generate\n`,
    );
    return false;
  }
}

// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const allResults: CheckResult[] = [];

  console.log(`\n${C.bold("  db:doctor \u2014 Local Dev Environment Check")}\n`);

  // Section 1: Docker Compose services
  console.log(C.bold("  [1/3] Docker Compose Services"));
  try {
    const services = parseCompose();
    if (services.length === 0) {
      allResults.push({
        label: "compose:services",
        status: "fail",
        message: "no services found in docker-compose.yml",
      });
      print(allResults[allResults.length - 1]);
    } else {
      const dockerResults = await checkDockerServices(services);
      allResults.push(...dockerResults);
      dockerResults.forEach(print);
    }
  } catch (err: any) {
    allResults.push({
      label: "compose:parse",
      status: "fail",
      message: err.message,
    });
    print(allResults[allResults.length - 1]);
  }

  // Section 2: Prisma schema files
  console.log(`\n${C.bold("  [2/3] Prisma Schema")}`);
  const schemaResults = checkPrismaSchemas();
  allResults.push(...schemaResults);
  schemaResults.forEach(print);

  // Section 3: Prisma client
  console.log(`\n${C.bold("  [3/3] Prisma Client")}`);
  const clientResults = checkPrismaClient();
  allResults.push(...clientResults);
  clientResults.forEach(print);

  // If prisma client is not generated, try auto-generate
  const clientFailed = clientResults.some(
    (r) => r.status === "fail" && r.label === "prisma:client",
  );
  if (clientFailed) {
    const generated = tryAutoGenerate();
    if (generated) {
      const recheck = checkPrismaClient().filter(
        (r) => r.label === "prisma:client",
      );
      allResults.push(...recheck);
      recheck.forEach(print);
    }
  }

  // Summary
  const fails = allResults.filter((r) => r.status === "fail");
  const warns = allResults.filter((r) => r.status === "warn");
  const oks = allResults.filter((r) => r.status === "ok");

  console.log(
    `\n  ${C.bold("Summary:")}  ${C.ok(`${oks.length} passed`)},  ${C.fail(`${fails.length} failed`)},  ${C.warn(`${warns.length} warnings`)}\n`,
  );

  if (fails.length > 0) {
    console.log(C.fail("  Fix the issues above before starting the dev server.\n"));
    process.exit(1);
  } else {
    console.log(C.ok("  All checks passed! Ready to develop.\n"));
    process.exit(0);
  }
}

main().catch((err) => {
  console.error("\n  Unexpected error:", err);
  process.exit(2);
});
