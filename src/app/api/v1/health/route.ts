import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { jsonError } from "@/lib/http";

export async function GET() {
  try {
    const db = await getDb();
    await db.query("SELECT 1 AS ok");
    return NextResponse.json({
      status: "ok",
      service: "esahayak-stamp-order-api",
      database: {
        driver: db.driver,
        connected: true,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return jsonError(err);
  }
}
