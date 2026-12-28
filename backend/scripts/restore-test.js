/*
 * Restore test script: verifies SHA-256 checksums, decrypts DB + private_uploads backups,
 * restores the DB into an EMPTY temporary database (*_restore_check_tmp), checks row counts,
 * restores uploads into a temp directory and verifies file count, then cleans up both.
 *
 * USAGE:
 *   BACKUP_ENCRYPTION_KEY=<64-hex> node scripts/restore-test.js <path-to-manifest.json>
 */
require("dotenv").config();
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");
const { loadBackupKey, decryptBufferGcm, sha256Hex } = require("./backup-encrypted");

function resolvePgTool(tool) {
  const winPath = path.join("C:\\Program Files\\PostgreSQL\\18\\bin", `${tool}.exe`);
  if (process.platform === "win32" && fs.existsSync(winPath)) return winPath;
  return tool;
}

function runRestoreTest({ manifestPath, adminDatabaseUrl, backupKey = loadBackupKey() }) {
  const resolvedManifest = path.resolve(manifestPath);
  const manifestDir = path.dirname(resolvedManifest);
  const manifest = JSON.parse(fs.readFileSync(resolvedManifest, "utf8"));

  const dbEnc = fs.readFileSync(path.join(manifestDir, manifest.dbFile));
  if (sha256Hex(dbEnc) !== manifest.dbSha256) {
    throw new Error("DB backup SHA-256 checksum mismatch!");
  }
  const uploadsEnc = fs.readFileSync(path.join(manifestDir, manifest.uploadsFile));
  if (sha256Hex(uploadsEnc) !== manifest.uploadsSha256) {
    throw new Error("Uploads backup SHA-256 checksum mismatch!");
  }

  const dbPlain = decryptBufferGcm(dbEnc, backupKey);
  const uploadsPlain = JSON.parse(decryptBufferGcm(uploadsEnc, backupKey).toString("utf8"));
  if (!Array.isArray(uploadsPlain.files) || uploadsPlain.files.length !== manifest.uploadsCount) {
    throw new Error("Restored uploads file count mismatch!");
  }

  const u = new URL(adminDatabaseUrl);
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password || "") };
  const tempDb = `sg_restore_check_${Date.now()}_tmp`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-restore-"));
  const tmpDump = path.join(tmpDir, "restored.dump");
  const tmpUploadsDir = path.join(tmpDir, "private_uploads");
  fs.mkdirSync(tmpUploadsDir, { recursive: true });
  fs.writeFileSync(tmpDump, dbPlain);

  const psql = resolvePgTool("psql");
  const pgRestore = resolvePgTool("pg_restore");
  const runPsql = (sql, db = "postgres") => {
    const res = cp.spawnSync(
      psql,
      ["-h", u.hostname, "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", db, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql],
      { env, encoding: "utf8" }
    );
    if (res.status !== 0) throw new Error(`psql failed: ${res.stderr || res.stdout}`);
    return res.stdout.trim();
  };

  try {
    runPsql(`CREATE DATABASE "${tempDb}";`);
    const restRes = cp.spawnSync(
      pgRestore,
      ["-h", u.hostname, "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", tempDb, "--no-owner", "--no-privileges", tmpDump],
      { env, encoding: "utf8" }
    );
    if (restRes.status !== 0) {
      throw new Error(`pg_restore failed: ${restRes.stderr || restRes.stdout}`);
    }

    const userCount = Number(runPsql('SELECT count(*) FROM "User";', tempDb));
    const tableCount = Number(
      runPsql("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';", tempDb)
    );

    for (const f of uploadsPlain.files) {
      const safeName = path.basename(f.name);
      fs.writeFileSync(path.join(tmpUploadsDir, safeName), Buffer.from(f.dataBase64, "base64"));
    }
    const restoredUploadCount = fs.readdirSync(tmpUploadsDir).length;

    return {
      ok: true,
      restoredUsers: userCount,
      restoredTables: tableCount,
      restoredUploads: restoredUploadCount,
    };
  } finally {
    try {
      runPsql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${tempDb}' AND pid <> pg_backend_pid();`);
      runPsql(`DROP DATABASE IF EXISTS "${tempDb}";`);
    } catch {
      // Best-effort cleanup
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const manifestPath = process.argv[2];
  if (!manifestPath || !process.env.DATABASE_URL) {
    console.error("Usage: DATABASE_URL=... BACKUP_ENCRYPTION_KEY=... node scripts/restore-test.js <manifest.json>");
    process.exit(1);
  }
  const result = runRestoreTest({ manifestPath, adminDatabaseUrl: process.env.DATABASE_URL });
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { runRestoreTest };
