/*
 * Fast git history scanner: inspects ALL commits and blobs in history for
 * accidentally committed .env files, database dumps, uploads, private keys, live
 * Razorpay keys, cloud/git tokens, and legacy hardcoded passwords.
 *
 * Prints ONLY commit/path metadata and rule name — NEVER prints matched secret text.
 */
const cp = require("child_process");
const path = require("path");

const repoRoot = path.resolve(__dirname, "../..");

const FORBIDDEN_PATHS = [
  { name: "Env file", re: /(^|\/)\.env($|\.(?!example$))/i },
  { name: "Database dump", re: /\.(dump|bak|sql\.gz)$/i },
  { name: "Backup directory artifact", re: /(^|\/)backups\//i },
  { name: "Private key file", re: /\.(pem|key|p12|pfx)$/i },
  { name: "Upload artifact", re: /(^|\/)(?:private_uploads|backend\/uploads|backend\/src\/uploads)\//i },
];

const SECRET_PATTERNS = [
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, grep: "-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----" },
  { name: "Razorpay LIVE key", re: /rzp_live_[A-Za-z0-9]{10,}/, grep: "rzp_live_[A-Za-z0-9]{10,}" },
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/, grep: "AKIA[0-9A-Z]{16}" },
  { name: "GitHub token", re: /gh[pousr]_[A-Za-z0-9]{30,}/, grep: "gh[pousr]_[A-Za-z0-9]{30,}" },
  { name: "Slack token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/, grep: "xox[baprs]-[A-Za-z0-9-]{10,}" },
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{35}/, grep: "AIza[0-9A-Za-z_-]{35}" },
  { name: "Legacy hardcoded demo password", re: /ShieldGuard123!/, grep: "ShieldGuard123!" },
];

const SKIP_PATHS = new Set([
  "backend/scripts/secret-scan.js",
  "backend/scripts/git-history-scan.js",
  "package-lock.json",
  "backend/package-lock.json",
  "frontend/package-lock.json",
  "e2e/package-lock.json",
]);

function classifyHistoryPath(filePath) {
  const hits = [];
  for (const rule of FORBIDDEN_PATHS) {
    if (rule.re.test(filePath)) hits.push(rule.name);
  }
  return hits;
}

function scanBlobText(text) {
  const hits = [];
  if (!text || text.includes("\0")) return hits;
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(text)) hits.push(pat.name);
  }
  return hits;
}

function scanGitHistory(cwd = repoRoot) {
  // 1. Check every path ever touched across all branches/commits.
  const nameRes = cp.spawnSync(
    "git",
    ["log", "--all", "--pretty=format:%h", "--name-only"],
    { cwd, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 }
  );
  if (nameRes.status !== 0) {
    throw new Error(`git log failed: ${nameRes.stderr || nameRes.stdout}`);
  }

  let currentCommit = "";
  const seenPaths = new Map();
  let commitsScanned = 0;
  for (const rawLine of nameRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[0-9a-f]{7,40}$/i.test(line)) {
      currentCommit = line;
      commitsScanned += 1;
      continue;
    }
    const pHits = classifyHistoryPath(line);
    if (pHits.length > 0 && !seenPaths.has(line)) {
      seenPaths.set(line, { path: line, firstSeenCommit: currentCommit, rules: pHits });
    }
  }

  // 2. Get all commit hashes and scan contents with git grep -E -l (filenames only — NEVER prints matched secrets!).
  const revRes = cp.spawnSync("git", ["rev-list", "--all"], { cwd, encoding: "utf8" });
  if (revRes.status !== 0) {
    throw new Error(`git rev-list failed: ${revRes.stderr || revRes.stdout}`);
  }
  const commits = revRes.stdout.split(/\r?\n/).filter(Boolean);

  const findingMap = new Map();
  for (const pat of SECRET_PATTERNS) {
    // Run one git grep across all commits in a single process call (filenames only: -l).
    const res = cp.spawnSync(
      "git",
      ["grep", "-l", "-E", pat.grep, ...commits],
      { cwd, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }
    );
    if (res.status !== 0 && res.status !== 1) continue;
    for (const hitLine of (res.stdout || "").split(/\r?\n/).filter(Boolean)) {
      const colon = hitLine.indexOf(":");
      if (colon === -1) continue;
      const commitSha = hitLine.slice(0, colon).slice(0, 7);
      const filePath = hitLine.slice(colon + 1);
      if (SKIP_PATHS.has(filePath)) continue;
      const key = `${pat.name}::${filePath}`;
      if (!findingMap.has(key)) {
        findingMap.set(key, { path: filePath, rule: pat.name, commits: new Set() });
      }
      findingMap.get(key).commits.add(commitSha);
    }
  }

  const blobFindings = [...findingMap.values()].map((entry) => ({
    path: entry.path,
    rule: entry.rule,
    commitCount: entry.commits.size,
    sampleCommits: [...entry.commits].slice(0, 5),
  }));

  return {
    commitsScanned,
    pathFindings: [...seenPaths.values()],
    blobFindings,
  };
}

if (require.main === module) {
  const report = scanGitHistory();
  console.log(JSON.stringify(report, null, 2));
}

module.exports = {
  classifyHistoryPath,
  scanBlobText,
  scanGitHistory,
};
