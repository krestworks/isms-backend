"use strict";
// One-off cleanup: PublicHoliday had no unique constraint, so repeated clicks
// on "Load Kenya Defaults" (or any repeat create) silently piled up duplicate
// rows for the same name+date+stationId. Run once before the schema push that
// adds the @@unique([name, date, stationId]) constraint.
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

async function main() {
  const all = await prisma.publicHoliday.findMany({ orderBy: { createdAt: "asc" } });
  const seen = new Map(); // key -> keeper id
  const toDelete = [];

  for (const h of all) {
    const key = `${h.name.trim().toLowerCase()}|${new Date(h.date).toISOString().split("T")[0]}|${h.stationId}`;
    if (seen.has(key)) {
      toDelete.push(h.id);
    } else {
      seen.set(key, h.id);
    }
  }

  if (toDelete.length === 0) {
    console.log("No duplicate holidays found.");
    return;
  }

  console.log(`Found ${toDelete.length} duplicate holiday row(s) out of ${all.length} total — deleting, keeping the oldest of each group.`);
  await prisma.publicHoliday.deleteMany({ where: { id: { in: toDelete } } });
  console.log("Done.");
}

main().finally(() => prisma.$disconnect());
