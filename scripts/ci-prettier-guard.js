#!/usr/bin/env node

/**
 * CI guard — 在 pull_request 入口下禁止执行会写文件的 format 命令。
 * 用法: node scripts/ci-prettier-guard.js [workflow-file]
 * 默认检查 .github/workflows/prettier.yaml
 *
 * 使用纯正则解析 workflow yaml 的 steps.run 字段，无需额外依赖。
 */

const fs = require('fs');
const path = require('path');

const workflowFile =
  process.argv[2] ||
  path.join(__dirname, '..', '.github', 'workflows', 'prettier.yaml');

const event = process.env.GITHUB_EVENT_NAME;
if (event !== 'pull_request') {
  console.log(`GITHUB_EVENT_NAME=${event || '(unset)'}，跳过 PR guard 检查。`);
  process.exit(0);
}

const raw = fs.readFileSync(workflowFile, 'utf8');

const WRITE_PATTERNS = [
  /prettier\s+--write/,
  /\bpnpm\s+run\s+format\b/,
  /\byarn\s+format\b/,
  /\bnpm\s+run\s+format\b/,
];

// 从 yaml 文本中提取每个 step 的 name 和 run 字段
function extractSteps(content) {
  const steps = [];
  const lines = content.split('\n');
  let currentName = '';
  let currentRun = '';
  let inRun = false;
  let runIndent = 0;

  for (const line of lines) {
    const nameMatch = line.match(/^\s+-?\s*name:\s*(.+)/);
    if (nameMatch) {
      currentName = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
    }

    const runMatch = line.match(/^(\s+)run:\s*(.*)/);
    if (runMatch) {
      // 保存上一个 step
      if (currentRun) {
        steps.push({ name: currentName, run: currentRun.trim() });
      }
      runIndent = runMatch[1].length;
      currentRun = runMatch[2];
      inRun = true;
      continue;
    }

    if (inRun) {
      // 多行 run 值（以 | 开头时后续缩进的行）
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent > runIndent && line.trim()) {
        currentRun += '\n' + line.trim();
      } else if (line.trim() === '' && currentRun) {
        // 空行可能还在 run 块内
      } else {
        // 新的 key，结束当前 run
        if (currentRun) {
          steps.push({ name: currentName, run: currentRun.trim() });
          currentRun = '';
        }
        inRun = false;
      }
    }
  }

  // 最后一条
  if (currentRun) {
    steps.push({ name: currentName, run: currentRun.trim() });
  }

  return steps;
}

const steps = extractSteps(raw);
let violated = false;

for (const step of steps) {
  for (const pattern of WRITE_PATTERNS) {
    if (pattern.test(step.run)) {
      console.error(
        `[guard] step "${step.name || '(unnamed)'}" ` +
          `匹配到写文件命令 (${pattern})，pull_request 入口下禁止。`
      );
      violated = true;
    }
  }
}

if (violated) {
  console.error('\n[guard] prettier 工作流在 pull_request 入口下包含会改写文件的命令，CI 检查失败。');
  console.error('请移除 format (--write) 步骤，仅使用 prettier --check 做只读检查。');
  process.exit(1);
} else {
  console.log('[guard] prettier 工作流只读检查通过。');
}
