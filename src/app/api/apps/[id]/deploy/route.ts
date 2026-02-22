import { getUserId, getOwnedApp, unauthorized, notFound } from "@/lib/auth";
import { checkDeployLimit } from "@/lib/ratelimit";
import { deployApp, acquireDeployLock, releaseDeployLock } from "@/lib/cf-deploy";
import { NextResponse } from "next/server";

// POST /api/apps/:id/deploy
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = getUserId(req);
  if (!userId) return unauthorized();

  const rl = await checkDeployLimit(userId);
  if (rl.limited) return rl.response;

  const { id } = await params;
  const app = await getOwnedApp(id, userId);
  if (!app) return notFound();

  const files = app.files ? JSON.parse(app.files) as Record<string, string> : {};
  if (Object.keys(files).length === 0) {
    return NextResponse.json({ error: "No files to deploy" }, { status: 400 });
  }

  // Atomic deploy lock
  const locked = await acquireDeployLock(id);
  if (!locked) {
    return NextResponse.json({ error: "Deploy already in progress" }, { status: 409 });
  }

  try {
    const result = await deployApp(id, files, app.cfD1Id, app.cfScriptName);

    await releaseDeployLock(id, "deployed", {
      deployedUrl: result.url,
      cfScriptName: result.scriptName,
      cfD1Id: result.d1Id,
    });

    return NextResponse.json({ url: result.url });
  } catch (err) {
    console.error("[deploy] error:", err);
    // Release lock on failure — revert to draft
    await releaseDeployLock(id, "draft");
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Deploy failed" },
      { status: 500 },
    );
  }
}
