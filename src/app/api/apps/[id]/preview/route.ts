import { getUserId, getOwnedApp, unauthorized, notFound } from "@/lib/auth";
import { deployStagingApp } from "@/lib/cf-deploy";
import { NextResponse } from "next/server";

// POST /api/apps/:id/preview — deploy to staging worker for live preview
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = getUserId(req);
  if (!userId) return unauthorized();

  const { id } = await params;
  const app = await getOwnedApp(id, userId);
  if (!app) return notFound();

  const files = app.files ? JSON.parse(app.files) as Record<string, string> : {};
  if (Object.keys(files).length === 0) {
    return NextResponse.json({ error: "No files to preview" }, { status: 400 });
  }

  try {
    const result = await deployStagingApp(
      id,
      files,
      app.cfDevD1Id ?? null,
      app.cfDevScriptName ?? null,
    );
    return NextResponse.json({ url: result.url });
  } catch (err) {
    console.error("[preview] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Preview deploy failed" },
      { status: 500 },
    );
  }
}
