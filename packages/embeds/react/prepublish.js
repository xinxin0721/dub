const fs = require("fs");
const path = require("path");

const pkgPath = path.resolve(__dirname, "package.json");
const backupPath = path.resolve(__dirname, ".package.json.prepublish");

const packageDirMap = {
  "@dub/embed-core": "../core",
};

// --restore mode: called by postpublish to put the original back
if (process.argv.includes("--restore")) {
  if (fs.existsSync(backupPath)) {
    fs.copyFileSync(backupPath, pkgPath);
    fs.unlinkSync(backupPath);
    console.log("package.json restored after publish.");
  }
  process.exit(0);
}

// If a backup exists from a previous failed run, restore it first
if (fs.existsSync(backupPath)) {
  fs.copyFileSync(backupPath, pkgPath);
  fs.unlinkSync(backupPath);
  console.log("Recovered package.json from previous failed publish.");
}

const original = fs.readFileSync(pkgPath, "utf-8");
const pkg = JSON.parse(original);

const errors = [];
let modified = false;

if (pkg.dependencies) {
  for (const [dep, range] of Object.entries(pkg.dependencies)) {
    if (range !== "workspace:*") continue;

    const relDir = packageDirMap[dep] || path.join("..", dep.replace("@dub/", ""));
    const depPkgPath = path.resolve(__dirname, relDir, "package.json");

    let depPkg;
    try {
      depPkg = JSON.parse(fs.readFileSync(depPkgPath, "utf-8"));
    } catch (e) {
      errors.push(`Cannot resolve "${dep}": expected package.json at ${depPkgPath}`);
      continue;
    }

    pkg.dependencies[dep] = `^${depPkg.version}`;
    modified = true;
  }
}

if (errors.length > 0) {
  for (const msg of errors) console.error(`ERROR: ${msg}`);
  process.exit(1);
}

if (modified) {
  fs.writeFileSync(backupPath, original);
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  console.log("Dependencies patched for publish (original backed up).");
} else {
  console.log("No workspace:* dependencies to patch.");
}
