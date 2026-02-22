import { db } from "./db";
import { apps } from "./schema";
import { eq, and } from "drizzle-orm";
import { NextResponse } from "next/server";

const DEV_KEY = "bsf-dev-2026";
const DEV_USER_ID = "dev-user";

/**
 * Extract authenticated user ID from request.
 * Dev mode: X-Dev-Key header maps to fixed dev_user_id.
 * Production: JWT Bearer token (TODO — Task 6).
 */
export function getUserId(req: Request): string | null {
  const devKey = req.headers.get("X-Dev-Key");
  if (devKey === DEV_KEY) return DEV_USER_ID;

  // TODO: JWT verification for production (Task 6)
  // const auth = req.headers.get("Authorization");
  // if (auth?.startsWith("Bearer ")) { ... verify JWT ... }

  // For now, also accept X-User-Id in dev (test UI compat)
  const userId = req.headers.get("X-User-Id");
  if (userId) return userId;

  return null;
}

/**
 * Verify the authenticated user owns the given app.
 * Returns the app record if owned, null otherwise.
 */
export async function getOwnedApp(appId: string, userId: string) {
  const [app] = await db
    .select()
    .from(apps)
    .where(and(eq(apps.id, appId), eq(apps.userId, userId)));
  return app ?? null;
}

/**
 * Standard 401 response.
 */
export function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/**
 * Standard 404 response (used for ownership mismatch too, to avoid leaking app existence).
 */
export function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
