/*
 * Safe, idempotent data migration: encrypt legacy Customer.nationalId (and re-encrypt
 * any older AES-256-GCM key versions on Customer.{nationalIdEnc,bankAccountEnc} and
 * User.totpSecretEnc to the active DATA_ENCRYPTION_ACTIVE_VERSION).
 *
 * USAGE:
 *   Dry run:
 *     node scripts/encrypt-customer-pii.js --dry-run
 *   Execute (requires a verified non-empty backup file):
 *     node scripts/encrypt-customer-pii.js --backup-file ../backups/pre_phase5b.dump
 *
 * ROLLBACK NOTE:
 *   Restore from the verified pg_dump backup passed via --backup-file, OR keep the
 *   previous encryption key version in DATA_ENCRYPTION_KEYS so older envelopes remain
 *   readable without re-writing rows.
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const prisma = require("../src/config/prisma");
const { disconnectDatabase } = require("../src/config/database");
const {
  encryptSecret,
  decryptSecret,
  getActiveKeyVersion,
  getEnvelopeVersion,
  maskSensitiveTail,
} = require("../src/utils/encryption");

async function runEncryptionMigration({ dryRun = false, backupFile = null } = {}) {
  const activeVersion = getActiveKeyVersion();

  if (!dryRun) {
    if (!backupFile) {
      throw new Error("Refusing to migrate without --backup-file <path-to-verified-dump> (or pass --dry-run)");
    }
    const resolved = path.resolve(backupFile);
    if (!fs.existsSync(resolved) || fs.statSync(resolved).size <= 0) {
      throw new Error(`Backup file missing or empty: ${resolved}`);
    }
  }

  const beforeCustomerCount = await prisma.customer.count();
  const beforeUserCount = await prisma.user.count();

  const customers = await prisma.customer.findMany({
    select: {
      id: true,
      nationalId: true,
      nationalIdEnc: true,
      nationalIdMasked: true,
      bankAccountEnc: true,
      bankAccountMasked: true,
    },
  });
  const usersWithTotp = await prisma.user.findMany({
    where: { totpSecretEnc: { not: null } },
    select: { id: true, totpSecretEnc: true },
  });

  let customersToEncrypt = 0;
  let customersToRotate = 0;
  let usersToRotate = 0;

  for (const c of customers) {
    let nextData = null;
    if (c.nationalId && !c.nationalIdEnc) {
      customersToEncrypt += 1;
      const enc = encryptSecret(c.nationalId, activeVersion);
      if (decryptSecret(enc) !== c.nationalId) {
        throw new Error(`Round-trip verification failed for Customer #${c.id}`);
      }
      nextData = {
        ...(nextData || {}),
        nationalId: null,
        nationalIdEnc: enc,
        nationalIdMasked: maskSensitiveTail(c.nationalId),
      };
    } else if (c.nationalIdEnc && getEnvelopeVersion(c.nationalIdEnc) !== activeVersion) {
      customersToRotate += 1;
      const plain = decryptSecret(c.nationalIdEnc);
      const reEnc = encryptSecret(plain, activeVersion);
      if (decryptSecret(reEnc) !== plain) {
        throw new Error(`Rotation round-trip failed for Customer #${c.id} nationalIdEnc`);
      }
      nextData = { ...(nextData || {}), nationalIdEnc: reEnc };
    }

    if (c.bankAccountEnc && getEnvelopeVersion(c.bankAccountEnc) !== activeVersion) {
      customersToRotate += 1;
      const plain = decryptSecret(c.bankAccountEnc);
      const reEnc = encryptSecret(plain, activeVersion);
      if (decryptSecret(reEnc) !== plain) {
        throw new Error(`Rotation round-trip failed for Customer #${c.id} bankAccountEnc`);
      }
      nextData = { ...(nextData || {}), bankAccountEnc: reEnc };
    }

    if (!dryRun && nextData) {
      await prisma.customer.update({ where: { id: c.id }, data: nextData, select: { id: true } });
    }
  }

  for (const u of usersWithTotp) {
    if (getEnvelopeVersion(u.totpSecretEnc) !== activeVersion) {
      usersToRotate += 1;
      const plain = decryptSecret(u.totpSecretEnc);
      const reEnc = encryptSecret(plain, activeVersion);
      if (decryptSecret(reEnc) !== plain) {
        throw new Error(`Rotation round-trip failed for User #${u.id} totpSecretEnc`);
      }
      if (!dryRun) {
        await prisma.user.update({ where: { id: u.id }, data: { totpSecretEnc: reEnc }, select: { id: true } });
      }
    }
  }

  const afterCustomerCount = await prisma.customer.count();
  const afterUserCount = await prisma.user.count();
  if (afterCustomerCount !== beforeCustomerCount || afterUserCount !== beforeUserCount) {
    throw new Error("Row count mismatch detected after encryption migration!");
  }

  return {
    dryRun,
    activeVersion,
    beforeCustomerCount,
    afterCustomerCount,
    beforeUserCount,
    afterUserCount,
    customersToEncrypt,
    customersToRotate,
    usersToRotate,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const idx = args.indexOf("--backup-file");
  const backupFile = idx !== -1 ? args[idx + 1] : null;

  runEncryptionMigration({ dryRun, backupFile })
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error("MIGRATION FAILED:", err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectDatabase();
    });
}

module.exports = { runEncryptionMigration };
