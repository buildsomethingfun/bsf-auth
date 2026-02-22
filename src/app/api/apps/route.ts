import { db } from "@/lib/db";
import { apps } from "@/lib/schema";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { NextResponse } from "next/server";

// POST /api/apps — create app
export async function POST(req: Request) {
  try {
    const { name, userId } = await req.json();
    const id = randomUUID();

    await db.insert(apps).values({
      id,
      userId: userId || "dev-user",
      name: name || "Untitled App",
      files: JSON.stringify({}),
    });

    return NextResponse.json({ id });
  } catch (err) {
    console.error("[POST /api/apps] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 },
    );
  }
}

// GET /api/apps — list user's apps
export async function GET(req: Request) {
  const userId = req.headers.get("X-User-Id") || "dev-user";

  const results = await db
    .select({
      id: apps.id,
      name: apps.name,
      status: apps.status,
      deployedUrl: apps.deployedUrl,
      createdAt: apps.createdAt,
    })
    .from(apps)
    .where(eq(apps.userId, userId));

  return NextResponse.json(results);
}
