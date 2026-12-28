const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const { AppError, BadRequestError } = require("./errors");

// Magic-byte signatures verified against actual file contents (never trusting MIME/extension alone).
function matchesMagicBytes(ext, buf) {
  if (!buf || buf.length < 4) return false;
  switch (ext) {
    case ".pdf":
      return buf.subarray(0, 5).toString("ascii") === "%PDF-";
    case ".png":
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case ".jpg":
    case ".jpeg":
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case ".webp":
      return (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString("ascii") === "RIFF" &&
        buf.subarray(8, 12).toString("ascii") === "WEBP"
      );
    case ".doc":
      return (
        buf.length >= 8 &&
        buf[0] === 0xd0 &&
        buf[1] === 0xcf &&
        buf[2] === 0x11 &&
        buf[3] === 0xe0 &&
        buf[4] === 0xa1 &&
        buf[5] === 0xb1 &&
        buf[6] === 0x1a &&
        buf[7] === 0xe1
      );
    case ".docx":
      return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
    default:
      return false;
  }
}

function verifyFileMagicBytes(filePath, originalName) {
  const ext = path.extname(String(originalName || "")).toLowerCase();
  const fd = fs.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (!matchesMagicBytes(ext, header.subarray(0, bytesRead))) {
      throw new BadRequestError(
        `File content does not match declared '${ext || "unknown"}' format`,
        null,
        "INVALID_FILE_SIGNATURE"
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Pluggable malware scan hook:
// - Disabled by default (MALWARE_SCAN_ENABLED=false) for local dev without ClamAV.
// - When enabled (MALWARE_SCAN_ENABLED=true), FAILS CLOSED on any error, timeout, missing binary, or threat.
async function scanUploadedFile(filePath, scannerOverride = null) {
  const enabled = process.env.MALWARE_SCAN_ENABLED === "true";
  if (!enabled && !scannerOverride) {
    return { scanned: false, clean: true };
  }

  if (typeof scannerOverride === "function") {
    try {
      const result = await scannerOverride(filePath);
      if (!result || result.clean !== true) {
        throw new BadRequestError("Uploaded file failed malware scanning", null, "MALWARE_DETECTED");
      }
      return { scanned: true, clean: true };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError("Malware scanner unavailable; upload rejected (fail-closed)", 503, "SCANNER_UNAVAILABLE");
    }
  }

  const scanCmd = String(process.env.MALWARE_SCAN_COMMAND || "clamscan").trim();
  const res = cp.spawnSync(scanCmd, ["--no-summary", filePath], {
    encoding: "utf8",
    timeout: 15000,
  });

  if (res.error) {
    throw new AppError("Malware scanner unavailable; upload rejected (fail-closed)", 503, "SCANNER_UNAVAILABLE");
  }
  if (res.status === 1) {
    throw new BadRequestError("Uploaded file flagged by malware scanner", null, "MALWARE_DETECTED");
  }
  if (res.status !== 0) {
    throw new AppError("Malware scan failed; upload rejected (fail-closed)", 503, "SCANNER_UNAVAILABLE");
  }
  return { scanned: true, clean: true };
}

module.exports = {
  matchesMagicBytes,
  verifyFileMagicBytes,
  scanUploadedFile,
};
