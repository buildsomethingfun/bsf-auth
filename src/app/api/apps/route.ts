import { db } from "@/lib/db";
import { apps } from "@/lib/schema";
import { getUserId, unauthorized } from "@/lib/auth";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { NextResponse } from "next/server";

// POST /api/apps — create app
export async function POST(req: Request) {
  const userId = getUserId(req);
  if (!userId) return unauthorized();

  try {
    const { name } = await req.json();
    const id = randomUUID();

    await db.insert(apps).values({
      id,
      userId,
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
  const userId = getUserId(req);
  if (!userId) return unauthorized();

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
