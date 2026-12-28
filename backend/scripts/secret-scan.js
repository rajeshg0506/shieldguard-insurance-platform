/*
 * Lightweight secret scanner for CI and local pre-commit checks.
 * Scans git-tracked files for private keys, live Razorpay keys, cloud/git tokens,
 * accidentally committed .env files, and removed legacy demo passwords.
 */
const cp = require("child_process");
const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "../..");

const FORBIDDEN_PATHS = [
  /(^|\/)\.env($|\.(?!example$))/i,
  /\.pem$/i,
  /\.key$/i,
  /(^|\/)backups\/.*\.dump/i,
  /(^|\/)private_uploads\//i,
];

const SECRET_PATTERNS = [
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: "Razorpay LIVE key", re: /rzp_live_[A-Za-z0-9]{10,}/ },
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/ },
  { name: "GitHub token", re: /gh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: "Slack token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "Legacy hardcoded demo password", re: /ShieldGuard123!/ },
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/ },
];

const SKIP_FILES = new Set([
  "backend/scripts/secret-scan.js",
  "backend/scripts/git-history-scan.js",
  "package-lock.json",
  "backend/package-lock.json",
  "frontend/package-lock.json",
  "e2e/package-lock.json",
]);

function listTrackedFiles() {
  const res = cp.spawnSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ls-files failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.split(/\r?\n/).filter(Boolean);
}

function scanRepository() {
  const files = listTrackedFiles();
  const findings = [];

  for (const rel of files) {
    for (const bad of FORBIDDEN_PATHS) {
      if (bad.test(rel)) {
        findings.push({ file: rel, rule: `Forbidden tracked path (${bad})` });
      }
    }
    if (SKIP_FILES.has(rel)) continue;
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const stat = fs.statSync(abs);
    if (stat.size > 2 * 1024 * 1024) continue;

    const text = fs.readFileSync(abs, "utf8");
    if (text.includes("\0")) continue;

    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(text)) {
        findings.push({ file: rel, rule: pat.name });
      }
    }
  }

  return { scannedFiles: files.length, findings };
}

if (require.main === module) {
  const result = scanRepository();
  if (result.findings.length > 0) {
    console.error("SECRET SCAN FAILED:");
    for (const f of result.findings) {
      console.error(`  - ${f.file}: ${f.rule}`);
    }
    process.exit(1);
  }
  console.log(`SECRET SCAN OK (${result.scannedFiles} tracked files scanned, 0 findings)`);
}

module.exports = { scanRepository };
