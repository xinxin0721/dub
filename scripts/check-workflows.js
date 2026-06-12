#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const WORKFLOWS_DIR = path.resolve(__dirname, "..", ".github", "workflows");

const PNPM_RE = /\bpnpm\b/;
const PNPM_INSTALL_RE = /\bpnpm\s+(install|i)\b/;
const NODE_SETUP_ACTION = "actions/setup-node";
const PNPM_SETUP_ACTION = "pnpm/action-setup";

// ---------------------------------------------------------------------------
// 扫描 workflow 文件
// ---------------------------------------------------------------------------

function loadWorkflows(dir) {
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  return files.map((file) => {
    const content = fs.readFileSync(path.join(dir, file), "utf8");
    const doc = yaml.load(content);
    return { file, doc };
  });
}

// ---------------------------------------------------------------------------
// 分析单个 job
// ---------------------------------------------------------------------------

function analyzeJob(jobId, jobDef) {
  const steps = jobDef.steps || [];

  // 判断该 job 是否使用 pnpm
  const usesPnpm = steps.some((s) => {
    if (s.run && PNPM_RE.test(s.run)) return true;
    if (typeof s.uses === "string" && s.uses.startsWith(PNPM_SETUP_ACTION))
      return true;
    return false;
  });

  if (!usesPnpm) return null;

  let nodeSetup = null;
  let pnpmSetup = null;
  let depInstall = null;
  const execSteps = [];

  for (const step of steps) {
    const name = step.name || "(unnamed)";
    const uses = typeof step.uses === "string" ? step.uses : "";

    // Node setup
    if (uses.startsWith(NODE_SETUP_ACTION)) {
      const nodeVersion = step.with?.["node-version"] || "未指定";
      const cache = step.with?.cache || "无";
      nodeSetup = { name, action: uses, nodeVersion, cache };
    }

    // pnpm setup
    if (uses.startsWith(PNPM_SETUP_ACTION)) {
      const version = step.with?.version || "packageManager 字段";
      pnpmSetup = { name, action: uses, version };
    }

    // pnpm install
    if (step.run && PNPM_INSTALL_RE.test(step.run)) {
      depInstall = { name, cmd: step.run.trim() };
    }

    // 其他 pnpm 执行命令（排除 install 本身）
    if (step.run && PNPM_RE.test(step.run) && !PNPM_INSTALL_RE.test(step.run)) {
      execSteps.push({ name, cmd: step.run.trim() });
    }
  }

  return { jobId, nodeSetup, pnpmSetup, depInstall, execSteps };
}

// ---------------------------------------------------------------------------
// 格式化输出
// ---------------------------------------------------------------------------

const OK = "\x1b[32m✓\x1b[0m";
const FAIL = "\x1b[31m✗\x1b[0m";
const WARN_ICON = "\x1b[33m!\x1b[0m";

function printJobReport(wfFile, result) {
  const missing = [];

  console.log(`  Job: ${result.jobId}`);

  // pnpm setup
  if (result.pnpmSetup) {
    const s = result.pnpmSetup;
    console.log(
      `    [${OK}] pnpm setup    — step "${s.name}" (${s.action}, version: ${s.version})`,
    );
  } else {
    console.log(`    [${FAIL}] pnpm setup    — 未找到 ${PNPM_SETUP_ACTION}`);
    missing.push({
      item: "pnpm setup",
      detail: `缺少 ${PNPM_SETUP_ACTION}，pnpm 将不可用`,
    });
  }

  // Node setup
  if (result.nodeSetup) {
    const s = result.nodeSetup;
    console.log(
      `    [${OK}] Node setup    — step "${s.name}" (${s.action}, node: ${s.nodeVersion}, cache: ${s.cache})`,
    );
  } else {
    console.log(
      `    [${FAIL}] Node setup    — 未找到 ${NODE_SETUP_ACTION}`,
    );
    missing.push({
      item: "Node setup",
      detail: `缺少 ${NODE_SETUP_ACTION}，Node 版本不可控`,
    });
  }

  // 依赖安装
  if (result.depInstall) {
    console.log(
      `    [${OK}] 依赖安装      — step "${result.depInstall.name}" (${result.depInstall.cmd})`,
    );
  } else if (result.execSteps.length > 0) {
    console.log(`    [${FAIL}] 依赖安装      — 未找到 pnpm install`);
    missing.push({
      item: "依赖安装",
      detail: `存在 pnpm 执行命令但未先运行 pnpm install`,
    });
  } else {
    console.log(`    [${WARN_ICON}] 依赖安装      — 未找到 pnpm install（无后续执行命令）`);
  }

  // 构建 / 执行步骤
  if (result.execSteps.length > 0) {
    console.log(`    [${OK}] 构建/执行`);
    for (const s of result.execSteps) {
      const cmdPreview =
        s.cmd.length > 80 ? s.cmd.slice(0, 77) + "..." : s.cmd;
      console.log(`         → step "${s.name}" (${cmdPreview})`);
    }
  } else {
    console.log(`    [${WARN_ICON}] 构建/执行     — 无 pnpm 执行步骤`);
  }

  // 缺失项汇总
  if (missing.length > 0) {
    console.log();
    for (const m of missing) {
      console.log(
        `    \x1b[33m⚠  ${wfFile} > ${result.jobId} > ${m.item}\x1b[0m: ${m.detail}`,
      );
    }
  }

  console.log();
  return missing;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function main() {
  if (!fs.existsSync(WORKFLOWS_DIR)) {
    console.error(`目录不存在: ${WORKFLOWS_DIR}`);
    process.exit(2);
  }

  const workflows = loadWorkflows(WORKFLOWS_DIR);
  let totalMissing = 0;
  let scannedJobs = 0;

  for (const { file, doc } of workflows) {
    if (!doc || !doc.jobs) continue;

    const results = [];
    for (const [jobId, jobDef] of Object.entries(doc.jobs)) {
      const result = analyzeJob(jobId, jobDef);
      if (result) results.push(result);
    }

    if (results.length === 0) continue;

    console.log(`\n${"=".repeat(60)}`);
    console.log(`Workflow: ${file}  (${doc.name || file})`);
    console.log(`${"=".repeat(60)}\n`);

    for (const result of results) {
      scannedJobs++;
      const missing = printJobReport(file, result);
      totalMissing += missing.length;
    }
  }

  // 总结
  console.log("─".repeat(60));
  if (totalMissing === 0) {
    console.log(
      `\x1b[32m✓ 扫描完成: ${scannedJobs} 个 pnpm job，未发现缺失项。\x1b[0m`,
    );
  } else {
    console.log(
      `\x1b[31m✗ 扫描完成: ${scannedJobs} 个 pnpm job，发现 ${totalMissing} 个缺失项。\x1b[0m`,
    );
  }
  console.log();

  process.exit(totalMissing > 0 ? 1 : 0);
}

main();
