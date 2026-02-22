import { db } from "@/lib/db";
import { apps } from "@/lib/schema";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

// GET /api/apps/:id — app details + files
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const [app] = await db
    .select()
    .from(apps)
    .where(eq(apps.id, id));

  if (!app) {
    return NextResponse.json({ error: "App not found" }, { status: 404 });
  }

  return NextResponse.json({
    ...app,
    files: app.files ? JSON.parse(app.files) : {},
  });
}
