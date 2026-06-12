#!/usr/bin/env node

/**
 * GitHub Actions Workflow Pre-Check
 *
 * 扫描 .github/workflows/ 中使用 pnpm 的 workflow，
 * 检查每个 job 的 Node setup、pnpm setup、依赖安装和构建步骤。
 * 缺失项以 ✗ 标记并列出 workflow / job / step 名称。
 *
 * 用法：node scripts/check-workflows.mjs [--dir <path>]
 * 退出码：0 = 全部通过，1 = 有缺失项，2 = 运行时错误
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename, relative } from "node:path";
import yaml from "js-yaml";

// ── 配置 ─────────────────────────────────────────────────────────────────────

const DEFAULT_WORKFLOWS_DIR = ".github/workflows";
const YAML_EXT = [".yml", ".yaml"];

/**
 * 4 类需要检查的步骤。
 * matchUses(step.uses) — 匹配 action 引用（如 actions/setup-node@v4）
 * matchRun(step.run)   — 匹配 run: 块中的命令
 * required             — 缺失时是否视为错误（true）还是仅提示（false）
 */
const STEP_CHECKS = [
  {
    key: "nodeSetup",
    label: "Node.js setup",
    detail: "actions/setup-node",
    required: true,
    matchUses: (uses) => uses?.startsWith("actions/setup-node"),
    matchRun: () => false,
  },
  {
    key: "pnpmSetup",
    label: "pnpm setup",
    detail: "pnpm/action-setup",
    required: true,
    matchUses: (uses) => uses?.startsWith("pnpm/action-setup"),
    matchRun: () => false,
  },
  {
    key: "pnpmInstall",
    label: "pnpm install",
    detail: null,
    required: true,
    matchUses: () => false,
    matchRun: (run) => /\bpnpm\s+(install|i)\b/.test(run),
  },
  {
    key: "build",
    label: "build step",
    detail: null,
    required: false, // 不是所有 workflow 都需要 build（如 prettier）
    matchUses: () => false,
    matchRun: (run) => /\bpnpm\b.*\bbuild\b/.test(run),
  },
];

// ── 工具函数 ──────────────────────────────────────────────────────────────────

function isWorkflowFile(name) {
  return YAML_EXT.some((ext) => name.endsWith(ext));
}

/**
 * 判断一个 workflow 文档中是否使用了 pnpm。
 * 检查所有 job → step 的 uses 和 run 字段。
 */
function workflowUsesPnpm(doc) {
  const jobs = doc?.jobs ?? {};
  for (const jobDef of Object.values(jobs)) {
    const steps = jobDef?.steps ?? [];
    for (const step of steps) {
      if (step.uses?.startsWith("pnpm/")) return true;
      if (step.run && /\bpnpm\b/.test(step.run)) return true;
    }
  }
  return false;
}

/**
 * 分析单个 job 的步骤，返回每项检查的结果。
 */
function analyzeJob(jobDef) {
  const steps = jobDef?.steps ?? [];
  return STEP_CHECKS.map((check) => {
    let found = false;
    let matchedDetail = null;

    for (const step of steps) {
      if (check.matchUses(step.uses)) {
        found = true;
        matchedDetail = step.uses;
        break;
      }
      if (check.matchRun(step.run)) {
        found = true;
        // 取 run 命令的第一行作为摘要（去掉多余空白）
        matchedDetail = step.run.split("\n")[0].trim().slice(0, 60);
        break;
      }
    }

    return {
      key: check.key,
      label: check.label,
      required: check.required,
      found,
      detail: matchedDetail ?? check.detail,
    };
  });
}

/**
 * 分析单个 workflow 文件。
 * 返回 { fileName, workflowName, jobs, skipped, error }
 */
function analyzeWorkflow(filePath) {
  const fileName = basename(filePath);

  let doc;
  try {
    const content = readFileSync(filePath, "utf8");
    doc = yaml.load(content);
  } catch (err) {
    return { fileName, skipped: true, error: err.message };
  }

  if (!doc || !doc.jobs) {
    return { fileName, skipped: true, error: "no jobs found" };
  }

  if (!workflowUsesPnpm(doc)) {
    return { fileName, skipped: true };
  }

  const workflowName = doc.name ?? fileName;
  const jobs = [];

  for (const [jobName, jobDef] of Object.entries(doc.jobs)) {
    // 跳过 matrix 展开生成的特殊字段（如 strategy）
    if (typeof jobDef !== "object" || jobDef === null) continue;
    // 跳过没有 steps 的定义
    if (!Array.isArray(jobDef.steps)) continue;

    const checks = analyzeJob(jobDef);
    jobs.push({ jobName, checks });
  }

  return { fileName, workflowName, jobs, skipped: false };
}

// ── 输出 ──────────────────────────────────────────────────────────────────────

function printReport(results) {
  let requiredMissing = 0;
  let optionalMissing = 0;
  let missingWorkflows = 0;
  let errorCount = 0;

  for (const result of results) {
    if (result.error) {
      console.error(`\n  ⚠ ${result.fileName} — parse error: ${result.error}`);
      errorCount++;
      continue;
    }
    if (result.skipped) {
      console.log(`\n  ○ ${result.fileName} — skipped (no pnpm usage)`);
      continue;
    }

    let workflowHasMissing = false;

    for (const job of result.jobs) {
      console.log(`\n  ${result.fileName} → job: ${job.jobName}`);

      for (const check of job.checks) {
        if (check.found) {
          const detail = check.detail ? ` (${check.detail})` : "";
          console.log(`    ✓ ${check.label}${detail}`);
        } else if (check.required) {
          console.log(`    ✗ ${check.label}  ← MISSING`);
          requiredMissing++;
          workflowHasMissing = true;
        } else {
          console.log(`    ○ ${check.label}  (not found, optional)`);
          optionalMissing++;
        }
      }
    }

    if (workflowHasMissing) missingWorkflows++;
  }

  // 汇总
  console.log("");
  if (errorCount > 0) {
    console.error(
      `⚠ ${errorCount} file(s) had parse errors.`,
    );
  }
  if (requiredMissing > 0) {
    console.error(
      `✗ ${missingWorkflows} workflow(s) have ${requiredMissing} missing required step(s).`,
    );
  }
  if (optionalMissing > 0) {
    console.log(
      `  ${optionalMissing} optional step(s) not found (informational).`,
    );
  }
  if (requiredMissing === 0 && errorCount === 0) {
    console.log("✓ All pnpm workflow jobs have complete required setup.");
  }

  return requiredMissing > 0 || errorCount > 0;
}

// ── 入口 ──────────────────────────────────────────────────────────────────────

function main() {
  // 支持 --dir 参数自定义 workflow 目录
  const args = process.argv.slice(2);
  let workflowsDir = join(process.cwd(), DEFAULT_WORKFLOWS_DIR);

  const dirIdx = args.indexOf("--dir");
  if (dirIdx !== -1 && args[dirIdx + 1]) {
    workflowsDir = args[dirIdx + 1];
  }

  if (!existsSync(workflowsDir)) {
    console.error(
      `Error: workflows directory not found: ${relative(process.cwd(), workflowsDir) || workflowsDir}`,
    );
    process.exit(2);
  }

  let files;
  try {
    files = readdirSync(workflowsDir)
      .filter(isWorkflowFile)
      .sort();
  } catch (err) {
    console.error(`Error reading ${workflowsDir}: ${err.message}`);
    process.exit(2);
  }

  if (files.length === 0) {
    console.error("No workflow files (.yml/.yaml) found.");
    process.exit(2);
  }

  console.log("GitHub Actions Workflow Pre-Check");
  console.log(`Scanning ${files.length} workflow(s) in ${relative(process.cwd(), workflowsDir) || workflowsDir}…`);

  const results = files.map((f) =>
    analyzeWorkflow(join(workflowsDir, f)),
  );

  const hasProblems = printReport(results);
  process.exit(hasProblems ? 1 : 0);
}

main();
