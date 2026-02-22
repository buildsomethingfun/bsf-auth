import { streamText, stepCountIs, convertToModelMessages, type UIMessage } from "ai";
import { google } from "@ai-sdk/google";
import { db } from "@/lib/db";
import { apps, chatMessages } from "@/lib/schema";
import { createTools } from "@/lib/tools";
import { SYSTEM_PROMPT } from "@/lib/prompts";
import { getUserId, getOwnedApp, unauthorized, notFound } from "@/lib/auth";
import { checkChatLimit } from "@/lib/ratelimit";
import { randomUUID } from "crypto";

export async function POST(req: Request) {
  const userId = getUserId(req);
  if (!userId) return unauthorized();

  const rl = await checkChatLimit(userId);
  if (rl.limited) return rl.response;

  const body = await req.json();
  const messages: UIMessage[] = body.messages;

  // Get appId from headers or body
  const appId = req.headers.get("X-App-Id") || body.appId;

  // Ensure app exists and is owned by user
  let appRecord: { id: string } | undefined;
  if (appId) {
    const owned = await getOwnedApp(appId, userId);
    if (!owned) return notFound();
    appRecord = { id: owned.id };
  }

  if (!appRecord) {
    const newId = randomUUID();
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
