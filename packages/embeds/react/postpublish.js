const fs = require("fs");
const path = require("path");

const pkgPath = path.resolve(__dirname, "package.json");
const bakPath = pkgPath + ".bak";

if (fs.existsSync(bakPath)) {
  fs.writeFileSync(pkgPath, fs.readFileSync(bakPath, "utf-8"));
  fs.unlinkSync(bakPath);
  console.log("✅ package.json restored from backup.");
} else {
  console.log("ℹ️  No backup found — package.json was not modified.");
}
