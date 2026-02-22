import { getUserId, getOwnedApp, unauthorized, notFound } from "@/lib/auth";
import { checkDeployLimit } from "@/lib/ratelimit";
import { NextResponse } from "next/server";

// POST /api/apps/:id/deploy — placeholder, implemented in Task 5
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

  return NextResponse.json(
    { error: "Deploy not yet implemented", appId: id },
    { status: 501 },
  );
}
