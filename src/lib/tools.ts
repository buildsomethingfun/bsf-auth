import { tool, jsonSchema } from "ai";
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
      inputSchema: jsonSchema<{ filePath: string; content: string }>({
        type: "object",
        properties: {
          filePath: { type: "string", description: "File path (e.g. index.html, worker.js, style.css)" },
          content: { type: "string", description: "Complete file content" },
        },
        required: ["filePath", "content"],
      }),
      execute: async ({ filePath, content }) => {
        await updateAppFiles(appId, filePath, content);
        return { created: filePath };
      },
    }),

    readFile: tool({
      description: "Read a file from the app project",
      inputSchema: jsonSchema<{ filePath: string }>({
        type: "object",
        properties: {
          filePath: { type: "string", description: "File path to read" },
        },
        required: ["filePath"],
      }),
      execute: async ({ filePath }) => {
        const files = await getAppFiles(appId);
        return { content: files[filePath] ?? "File not found" };
      },
    }),

    createSchema: tool({
      description: "Define the D1 SQLite schema for this app",
      inputSchema: jsonSchema<{ sql: string }>({
        type: "object",
        properties: {
          sql: { type: "string", description: "CREATE TABLE statements for the app database" },
        },
        required: ["sql"],
      }),
      execute: async ({ sql }) => {
        await updateAppFiles(appId, "schema.sql", sql);
        return { created: "schema.sql" };
      },
    }),

    listFiles: tool({
      description: "List all files in the app project",
      inputSchema: jsonSchema<Record<string, never>>({
        type: "object",
        properties: {},
      }),
      execute: async () => {
        const files = await getAppFiles(appId);
        return { files: Object.keys(files) };
      },
    }),
  };
}
