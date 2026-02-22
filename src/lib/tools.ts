import { tool } from "ai";
import { z } from "zod";
import { db } from "./db";
import { apps } from "./schema";
import { eq } from "drizzle-orm";

type AppFiles = Record<string, string>;

async function getAppFiles(appId: string): Promise<AppFiles> {
  const [app] = await db.select({ files: apps.files }).from(apps).where(eq(apps.id, appId));
  if (!app?.files) return {};
  return JSON.parse(app.files) as AppFiles;
}

async function updateAppFiles(
  appId: string,
  filePath: string,
  content: string,
): Promise<void> {
  const files = await getAppFiles(appId);
  files[filePath] = content;
  await db
    .update(apps)
    .set({ files: JSON.stringify(files), updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(apps.id, appId));
}

export function createTools(appId: string) {
  return {
    createFile: tool({
      description: "Create or overwrite a file in the app project",
      parameters: z.object({
        filePath: z
          .string()
          .describe("File path (e.g. index.html, worker.js, style.css)"),
        content: z.string().describe("Complete file content"),
      }),
      execute: async ({ filePath, content }) => {
        await updateAppFiles(appId, filePath, content);
        return { created: filePath };
      },
    }),

    readFile: tool({
      description: "Read a file from the app project",
      parameters: z.object({ filePath: z.string() }),
      execute: async ({ filePath }) => {
        const files = await getAppFiles(appId);
        return { content: files[filePath] ?? "File not found" };
      },
    }),

    createSchema: tool({
      description: "Define the D1 SQLite schema for this app",
      parameters: z.object({
        sql: z
          .string()
          .describe("CREATE TABLE statements for the app database"),
      }),
      execute: async ({ sql }) => {
        await updateAppFiles(appId, "schema.sql", sql);
        return { created: "schema.sql" };
      },
    }),

    listFiles: tool({
      description: "List all files in the app project",
      parameters: z.object({}),
      execute: async () => {
        const files = await getAppFiles(appId);
        return { files: Object.keys(files) };
      },
    }),
  };
}
