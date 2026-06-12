const fs = require("fs");
const path = require("path");

const pkgPath = path.resolve(__dirname, "package.json");
const bakPath = pkgPath + ".bak";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Restore original package.json from backup (no-op if no backup exists). */
function restore() {
  try {
    if (fs.existsSync(bakPath)) {
      fs.writeFileSync(pkgPath, fs.readFileSync(bakPath, "utf-8"));
      fs.unlinkSync(bakPath);
    }
  } catch (_) {
    // best-effort cleanup
  }
}

function fatal(message) {
  console.error(message);
  restore();
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Signal / crash handlers — restore on abnormal termination
// ---------------------------------------------------------------------------
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    restore();
    process.exit(SIGNAL_EXIT_CODES[signal]);
  });
}

process.on("uncaughtException", (err) => {
  console.error(err);
  restore();
  process.exit(1);
});

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// If a previous run left a .bak behind, that is the true original.
let originalContent;
if (fs.existsSync(bakPath)) {
  originalContent = fs.readFileSync(bakPath, "utf-8");
} else {
  originalContent = fs.readFileSync(pkgPath, "utf-8");
}

const pkg = JSON.parse(originalContent);

// Map of workspace dependency names → relative directory from this package.
const packageDirMap = {
  "@dub/embed-core": "../core",
};

const depType = "dependencies";
let patched = false;

if (pkg[depType]) {
  for (const dep of Object.keys(pkg[depType])) {
    if (pkg[depType][dep] !== "workspace:*") continue;

    const depRelPath =
      packageDirMap[dep] || path.join("..", dep.replace("@dub/", ""));
    const depPkgPath = path.resolve(__dirname, depRelPath, "package.json");

    if (!fs.existsSync(depPkgPath)) {
      fatal(
        `❌ Cannot resolve workspace dependency "${dep}".\n` +
          `   Expected package.json at: ${depPkgPath}\n` +
          `   Check that the package directory exists or update packageDirMap in prepublish.js.`,
      );
    }

    try {
      const depPkg = JSON.parse(fs.readFileSync(depPkgPath, "utf-8"));
      if (!depPkg.version) {
        fatal(
          `❌ Dependency "${dep}" at ${depPkgPath} has no "version" field.`,
        );
      }
      pkg[depType][dep] = `^${depPkg.version}`;
      patched = true;
    } catch (e) {
      fatal(
        `❌ Failed to read version for workspace dependency "${dep}"\n` +
          `   Source: ${depPkgPath}\n` +
          `   Error: ${e.message}`,
      );
    }
  }
}

if (!patched) {
  // Idempotent: nothing to patch — clean up stale backup if present.
  if (fs.existsSync(bakPath)) {
    fs.unlinkSync(bakPath);
  }
  console.log("ℹ️  No workspace:* dependencies found, nothing to patch.");
  process.exit(0);
}

// 1. Back up original content
fs.writeFileSync(bakPath, originalContent);

// 2. Write patched package.json (only after backup is safely on disk)
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

console.log(
  "✅ Dependencies patched for publish.\n" +
    "   Original saved to package.json.bak — will be restored by postpublish.js or on signal.",
);
