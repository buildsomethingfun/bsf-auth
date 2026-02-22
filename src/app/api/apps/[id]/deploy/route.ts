import { NextResponse } from "next/server";

// POST /api/apps/:id/deploy — placeholder, implemented in Task 5
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return NextResponse.json(
    { error: "Deploy not yet implemented", appId: id },
    { status: 501 },
  );
}
