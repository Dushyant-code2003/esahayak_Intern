import { getDb } from "./client";

async function main() {
  const db = await getDb();
  console.log(`Database migrated successfully using driver: ${db.driver}`);
  await db.close();
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
