require("dotenv").config();

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run demo seed script when NODE_ENV=production.");
  process.exit(1);
}

const DEMO_PASSWORD = process.env.SEED_DEFAULT_PASSWORD;
if (!DEMO_PASSWORD || DEMO_PASSWORD.length < 12) {
  console.error(
    "SEED_DEFAULT_PASSWORD environment variable (min 12 characters) is required to run seed."
  );
  process.exit(1);
}

const bcrypt = require("bcrypt");
const { Pool } = require("pg");
const { PrismaPg } = require("@prisma/adapter-pg");
const { PrismaClient } = require("@prisma/client");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required to run the seed script.");
  process.exit(1);
}

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function upsertPlans() {
  const plans = [
    {
      code: "HLTH-ESS",
      name: "HealthCare Essential",
      policyType: "Health",
      description: "Core inpatient hospitalization, diagnostics, and emergency ambulance coverage.",
      baseAnnualRate: 620,
      minCoverage: 25000,
      maxCoverage: 250000,
      defaultDeductible: 500,
      durationMonths: 12,
      features: [
        "Cashless hospital network access",
        "Emergency room & ambulance cover",
        "Annual preventive health checkup",
        "24/7 telehealth consultations",
      ],
    },
    {
      code: "HLTH-FAM",
      name: "Family Shield Plus",
      policyType: "Health",
      description: "Comprehensive family floater plan covering hospitalization, maternity, and dental care.",
      baseAnnualRate: 1380,
      minCoverage: 50000,
      maxCoverage: 500000,
      defaultDeductible: 1000,
      durationMonths: 12,
      features: [
        "Up to 6 family members covered",
        "Maternity & newborn benefits",
        "Mental health & therapy sessions",
        "No-claim bonus up to 50%",
      ],
    },
    {
      code: "AUTO-CMP",
      name: "Auto Comprehensive",
      policyType: "Auto",
      description: "Full protection against collisions, theft, weather damage, and third-party liability.",
      baseAnnualRate: 940,
      minCoverage: 15000,
      maxCoverage: 150000,
      defaultDeductible: 750,
      durationMonths: 12,
      features: [
        "Zero-depreciation parts coverage",
        "Roadside assistance & towing",
        "Third-party bodily injury & property cover",
        "Rental car reimbursement",
      ],
    },
    {
      code: "HOME-PRM",
      name: "Home Protector Premier",
      policyType: "Home",
      description: "Protects structure, contents, liability, and temporary living expenses after disasters.",
      baseAnnualRate: 1120,
      minCoverage: 100000,
      maxCoverage: 1000000,
      defaultDeductible: 1500,
      durationMonths: 12,
      features: [
        "Fire, storm, and water damage cover",
        "Personal valuables & electronics protection",
        "Guest liability coverage",
        "Temporary relocation stipend",
      ],
    },
    {
      code: "LIFE-TRM",
      name: "Term Life Secure",
      policyType: "Life",
      description: "Affordable high-value term protection ensuring financial continuity for dependents.",
      baseAnnualRate: 540,
      minCoverage: 100000,
      maxCoverage: 2000000,
      defaultDeductible: 0,
      durationMonths: 12,
      features: [
        "Guaranteed level term benefit",
        "Accidental death rider option",
        "Critical illness accelerated payout",
        "Flexible nominee management",
      ],
    },
    {
      code: "TRVL-GLB",
      name: "Global Travel Assist",
      policyType: "Travel",
      description: "Worldwide medical emergencies, trip cancellations, and lost baggage coverage.",
      baseAnnualRate: 260,
      minCoverage: 10000,
      maxCoverage: 100000,
      defaultDeductible: 250,
      durationMonths: 12,
      features: [
        "International emergency medical cover",
        "Trip delay & cancellation refund",
        "Lost passport & baggage protection",
        "Emergency evacuation support",
      ],
    },
  ];

  const saved = [];
  for (const plan of plans) {
    const record = await prisma.policyPlan.upsert({
      where: { code: plan.code },
      update: plan,
      create: plan,
    });
    saved.push(record);
  }
  return saved;
}

async function main() {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const admin = await prisma.user.upsert({
    where: { email: "admin@shieldguard.demo" },
    update: {},
    create: {
      name: "Aarav Mehta",
      email: "admin@shieldguard.demo",
      password: passwordHash,
      role: "ADMIN",
    },
  });

  const agent = await prisma.user.upsert({
    where: { email: "agent@shieldguard.demo" },
    update: {},
    create: {
      name: "Maya Patel",
      email: "agent@shieldguard.demo",
      password: passwordHash,
      role: "AGENT",
    },
  });

  const customerUser = await prisma.user.upsert({
    where: { email: "customer@shieldguard.demo" },
    update: {},
    create: {
      name: "Rohan Verma",
      email: "customer@shieldguard.demo",
      password: passwordHash,
      role: "CUSTOMER",
    },
  });

  const customer = await prisma.customer.upsert({
    where: { userId: customerUser.id },
    update: {},
    create: {
      userId: customerUser.id,
      agentId: agent.id,
      phone: "+1-555-0142",
      dob: new Date("1991-06-14"),
      address: "420 Market Street, Apt 12B, San Francisco, CA",
      emergencyContact: "Priya Verma (+1-555-0199)",
    },
  });

  const plans = await upsertPlans();
  const healthPlan = plans.find((p) => p.code === "HLTH-FAM");
  const autoPlan = plans.find((p) => p.code === "AUTO-CMP");

  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  const endDate = new Date(now.getFullYear(), now.getMonth() + 9, 1);
  const expiringDate = new Date(now.getTime() + 18 * 24 * 60 * 60 * 1000);
  const expiredStart = new Date(now.getFullYear() - 1, now.getMonth() - 2, 1);

  const policy1 = await prisma.policy.upsert({
    where: { policyNumber: "POL-DEMO-1001" },
    update: {},
    create: {
      customerId: customer.id,
      planId: healthPlan?.id || null,
      policyNumber: "POL-DEMO-1001",
      policyType: "Health",
      premiumAmount: 1450,
      coverageAmount: 150000,
      deductible: 1000,
      billingCycle: "ANNUAL",
      startDate,
      endDate,
      status: "ACTIVE",
      notes: "Family floater covering policyholder and spouse.",
    },
  });

  const policy2 = await prisma.policy.upsert({
    where: { policyNumber: "POL-DEMO-1002" },
    update: {},
    create: {
      customerId: customer.id,
      planId: autoPlan?.id || null,
      policyNumber: "POL-DEMO-1002",
      policyType: "Auto",
      premiumAmount: 980,
      coverageAmount: 65000,
      deductible: 750,
      billingCycle: "QUARTERLY",
      startDate: expiredStart,
      endDate: expiringDate,
      status: "ACTIVE",
      notes: "Renewal due soon — send reminder.",
    },
  });

  await prisma.claim.upsert({
    where: { claimNumber: "CLM-DEMO-2001" },
    update: {},
    create: {
      policyId: policy1.id,
      claimNumber: "CLM-DEMO-2001",
      claimAmount: 4200,
      reason: "Emergency outpatient diagnostic imaging and orthopedic consultation.",
      status: "PENDING",
      incidentDate: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000),
    },
  });

  await prisma.claim.upsert({
    where: { claimNumber: "CLM-DEMO-2002" },
    update: {},
    create: {
      policyId: policy2.id,
      claimNumber: "CLM-DEMO-2002",
      claimAmount: 1850,
      approvedAmount: 1650,
      reason: "Front windshield replacement after highway stone impact.",
      status: "APPROVED",
      incidentDate: new Date(now.getTime() - 45 * 24 * 60 * 60 * 1000),
      reviewedById: agent.id,
      reviewedAt: new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000),
      reviewNotes: "Verified invoice and approved after $200 glass sub-limit adjustment.",
    },
  });

  await prisma.premiumPayment.upsert({
    where: { receiptNumber: "RCP-DEMO-3001" },
    update: {},
    create: {
      policyId: policy1.id,
      receiptNumber: "RCP-DEMO-3001",
      amount: 1450,
      dueDate: startDate,
      paymentDate: startDate,
      paymentStatus: "PAID",
      paymentMethod: "CARD",
      transactionRef: "TXN-DEMO-88412",
      notes: "Annual health premium paid in full.",
    },
  });

  await prisma.premiumPayment.upsert({
    where: { receiptNumber: "RCP-DEMO-3002" },
    update: {},
    create: {
      policyId: policy2.id,
      receiptNumber: "RCP-DEMO-3002",
      amount: 245,
      dueDate: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      paymentDate: now,
      paymentStatus: "OVERDUE",
      paymentMethod: "BANK_TRANSFER",
      notes: "Quarterly auto installment awaiting settlement.",
    },
  });

  const existingNotifCount = await prisma.notification.count({
    where: { userId: customerUser.id },
  });
  if (existingNotifCount === 0) {
    await prisma.notification.createMany({
      data: [
        {
          userId: customerUser.id,
          type: "POLICY_EXPIRING",
          title: "Auto Policy Expiring Soon",
          message: `Policy ${policy2.policyNumber} expires in 18 days. Contact your agent to renew.`,
          entityType: "Policy",
          entityId: policy2.id,
        },
        {
          userId: customerUser.id,
          type: "PAYMENT_OVERDUE",
          title: "Overdue Premium Payment",
          message: `Installment RCP-DEMO-3002 ($245.00) for policy ${policy2.policyNumber} is overdue.`,
          entityType: "Policy",
          entityId: policy2.id,
        },
      ],
    });
  }

  const existingAudit = await prisma.auditLog.count();
  if (existingAudit === 0) {
    await prisma.auditLog.create({
      data: {
        actorId: admin.id,
        action: "SYSTEM_SEEDED",
        entityType: "System",
        metadata: { plansCount: plans.length, demoUsers: 3 },
      },
    });
  }

  console.log("Seed completed successfully.");
  console.log("Demo accounts seeded using SEED_DEFAULT_PASSWORD:");
  console.log("  ADMIN:    admin@shieldguard.demo");
  console.log("  AGENT:    agent@shieldguard.demo");
  console.log("  CUSTOMER: customer@shieldguard.demo");
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
