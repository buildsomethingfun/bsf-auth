import { streamText, stepCountIs, convertToModelMessages, type UIMessage } from "ai";
import { google } from "@ai-sdk/google";
import { db } from "@/lib/db";
import { apps, chatMessages } from "@/lib/schema";
import { createTools } from "@/lib/tools";
import { SYSTEM_PROMPT } from "@/lib/prompts";
import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";

export async function POST(req: Request) {
  const body = await req.json();
  const messages: UIMessage[] = body.messages;

  // Get appId/userId from headers or body
  const appId = req.headers.get("X-App-Id") || body.appId;
  const userId = req.headers.get("X-User-Id") || body.userId || "dev-user";

  // Ensure app exists, create if needed
  let appRecord: { id: string } | undefined;
  if (appId) {
    const [existing] = await db
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.id, appId));
    appRecord = existing;
  }

  if (!appRecord) {
    const newId = appId || randomUUID();
    await db.insert(apps).values({
      id: newId,
      userId,
      name: "Untitled App",
      files: JSON.stringify({}),
    });
    appRecord = { id: newId };
  }

  const tools = createTools(appRecord.id);

  // Save the latest user message
  const lastMsg = messages[messages.length - 1];
  if (lastMsg?.role === "user") {
    const textContent = lastMsg.parts
      ?.filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("") || "";
    if (textContent) {
      await db.insert(chatMessages).values({
        id: randomUUID(),
        appId: appRecord.id,
        role: "user",
        content: textContent,
      });
    }
  }

  const result = streamText({
    model: google("gemini-2.5-pro-preview-06-05"),
    system: SYSTEM_PROMPT,
    messages: await convertToModelMessages(messages),
    tools,
    stopWhen: stepCountIs(10),
    onFinish: async ({ text }) => {
      if (text) {
        await db.insert(chatMessages).values({
          id: randomUUID(),
          appId: appRecord.id,
          role: "assistant",
          content: text,
        });
      }
    },
  });

  return result.toUIMessageStreamResponse({
    headers: {
      "X-App-Id": appRecord.id,
    },
  });
}
