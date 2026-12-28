/*
 * Encrypted backup script for PostgreSQL + private_uploads directory.
 * Encrypts artifacts using AES-256-GCM with BACKUP_ENCRYPTION_KEY (separate from DATA_ENCRYPTION_KEY!).
 * Writes SHA-256 checksum manifest and prunes backups older than BACKUP_RETENTION_DAYS (default 14).
 *
 * USAGE:
 *   BACKUP_ENCRYPTION_KEY=<64-hex> node scripts/backup-encrypted.js [--out-dir ../backups/encrypted]
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cp = require("child_process");

function loadBackupKey() {
  const raw = String(process.env.BACKUP_ENCRYPTION_KEY || "").trim();
  if (!raw || raw.length < 32) {
    throw new Error("BACKUP_ENCRYPTION_KEY (32+ chars) is required and must be separate from DATA_ENCRYPTION_KEY");
  }
  return /^[a-f0-9]{64}$/i.test(raw)
    ? Buffer.from(raw, "hex")
    : crypto.createHash("sha256").update(raw).digest();
}

function encryptBufferGcm(buf, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(buf), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: [4B magic "SGB1"][12B iv][16B authTag][ciphertext]
  return Buffer.concat([Buffer.from("SGB1", "ascii"), iv, tag, ct]);
}

function decryptBufferGcm(encBuf, key) {
  if (encBuf.length < 32 || encBuf.subarray(0, 4).toString("ascii") !== "SGB1") {
    throw new Error("Invalid encrypted backup format");
  }
  const iv = encBuf.subarray(4, 16);
  const tag = encBuf.subarray(16, 32);
  const ct = encBuf.subarray(32);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function packDirectoryAsJsonBuffer(dirPath) {
  const files = [];
  if (fs.existsSync(dirPath)) {
    for (const name of fs.readdirSync(dirPath)) {
      const full = path.join(dirPath, name);
      if (fs.statSync(full).isFile()) {
        files.push({
          name,
          dataBase64: fs.readFileSync(full).toString("base64"),
        });
      }
    }
  }
  return Buffer.from(JSON.stringify({ version: 1, files }), "utf8");
}

function resolvePgDump() {
  const winDefault = "C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe";
  if (process.platform === "win32" && fs.existsSync(winDefault)) return winDefault;
  return "pg_dump";
}

function createEncryptedBackup({ databaseUrl, uploadDir, outDir, retentionDays = 14, backupKey = loadBackupKey() }) {
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const u = new URL(databaseUrl);
  const dbName = u.pathname.replace(/^\//, "");
  const env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password || "") };

  const tmpDump = path.join(outDir, `.tmp-${stamp}.dump`);
  try {
    const dumpRes = cp.spawnSync(
      resolvePgDump(),
      ["-h", u.hostname, "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", dbName, "-Fc", "-f", tmpDump],
      { env, encoding: "utf8" }
    );
    if (dumpRes.status !== 0) {
      throw new Error(`pg_dump failed: ${dumpRes.stderr || dumpRes.stdout}`);
    }

    const dbPlain = fs.readFileSync(tmpDump);
    const dbEnc = encryptBufferGcm(dbPlain, backupKey);
    const dbEncName = `db-${stamp}.dump.enc`;
    fs.writeFileSync(path.join(outDir, dbEncName), dbEnc);

    const uploadsPlain = packDirectoryAsJsonBuffer(uploadDir);
    const uploadsEnc = encryptBufferGcm(uploadsPlain, backupKey);
    const uploadsEncName = `uploads-${stamp}.json.enc`;
    fs.writeFileSync(path.join(outDir, uploadsEncName), uploadsEnc);

    const manifest = {
      createdAt: new Date().toISOString(),
      stamp,
      dbFile: dbEncName,
      dbSha256: sha256Hex(dbEnc),
      dbPlainBytes: dbPlain.length,
      uploadsFile: uploadsEncName,
      uploadsSha256: sha256Hex(uploadsEnc),
      uploadsCount: JSON.parse(uploadsPlain.toString("utf8")).files.length,
    };
    const manifestName = `manifest-${stamp}.json`;
    fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(manifest, null, 2), "utf8");

    // Prune manifests and encrypted archives older than retentionDays.
    const cutoff = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    for (const file of fs.readdirSync(outDir)) {
      if (!file.endsWith(".enc") && !file.startsWith("manifest-")) continue;
      const full = path.join(outDir, file);
      if (fs.statSync(full).mtimeMs < cutoff) {
        fs.unlinkSync(full);
      }
    }

    return { manifestPath: path.join(outDir, manifestName), manifest };
  } finally {
    if (fs.existsSync(tmpDump)) fs.unlinkSync(tmpDump);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out-dir");
  const outDir = outIdx !== -1 ? path.resolve(args[outIdx + 1]) : path.resolve(__dirname, "../../backups/encrypted");
  const uploadDir = process.env.PRIVATE_UPLOAD_DIR
    ? path.resolve(process.env.PRIVATE_UPLOAD_DIR)
    : path.resolve(__dirname, "../private_uploads");
  const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || 14);
  if (!process.env.DATABASE_URL) {
    console.error("BACKUP FAILED: DATABASE_URL is required");
    process.exit(1);
  }
  const result = createEncryptedBackup({ databaseUrl: process.env.DATABASE_URL, uploadDir, outDir, retentionDays });
  console.log(JSON.stringify(result.manifest, null, 2));
}

module.exports = {
  loadBackupKey,
  encryptBufferGcm,
  decryptBufferGcm,
  sha256Hex,
  packDirectoryAsJsonBuffer,
  createEncryptedBackup,
};
