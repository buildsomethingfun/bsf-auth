import { getUserId, getOwnedApp, unauthorized, notFound } from "@/lib/auth";
import { NextResponse } from "next/server";

// GET /api/apps/:id — app details + files
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = getUserId(req);
  if (!userId) return unauthorized();

  const { id } = await params;
  const app = await getOwnedApp(id, userId);
  if (!app) return notFound();

  return NextResponse.json({
    ...app,
    files: app.files ? JSON.parse(app.files) : {},
  });
}
