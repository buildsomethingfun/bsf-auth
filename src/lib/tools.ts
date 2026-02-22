import { tool, jsonSchema } from "ai";
import { db } from "./db";
import { apps } from "./schema";
import { eq } from "drizzle-orm";

type AppFiles = Record<string, string>;

const FILE_PATH_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\-/]*$/;
const MAX_FILE_SIZE = 500 * 1024; // 500KB
const MAX_FILES = 20;
const MAX_TOTAL_SIZE = 5 * 1024 * 1024; // 5MB

function validateFilePath(filePath: string): string | null {
  if (!FILE_PATH_RE.test(filePath)) return "Invalid file path characters";
  if (filePath.includes("../") || filePath.includes("..\\")) return "Path traversal not allowed";
  if (filePath.startsWith("/")) return "Absolute paths not allowed";
  return null;
}

async function getAppFiles(appId: string): Promise<AppFiles> {
  const [app] = await db.select({ files: apps.files }).from(apps).where(eq(apps.id, appId));
  if (!app?.files) return {};
  return JSON.parse(app.files) as AppFiles;
}

async function updateAppFiles(
  appId: string,
  filePath: string,
  content: string,
): Promise<{ error?: string }> {
  // Validate path
  const pathErr = validateFilePath(filePath);
  if (pathErr) return { error: pathErr };

  // Validate file size
  if (content.length > MAX_FILE_SIZE) {
    return { error: `File too large (${Math.round(content.length / 1024)}KB). Max: 500KB` };
  }

  const files = await getAppFiles(appId);

  // Check file count (allow overwrite of existing)
  if (!(filePath in files) && Object.keys(files).length >= MAX_FILES) {
    return { error: `Max ${MAX_FILES} files per app` };
  }

  // Check total size
  const totalSize = Object.values(files).reduce((sum, f) => sum + f.length, 0)
    - (files[filePath]?.length ?? 0) + content.length;
  if (totalSize > MAX_TOTAL_SIZE) {
    return { error: `Total project size would exceed 5MB` };
  }

  files[filePath] = content;
  await db
    .update(apps)
    .set({ files: JSON.stringify(files), updatedAt: Math.floor(Date.now() / 1000) })
    .where(eq(apps.id, appId));

  return {};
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
        const result = await updateAppFiles(appId, filePath, content);
        if (result.error) return { error: result.error };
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
        const result = await updateAppFiles(appId, "schema.sql", sql);
        if (result.error) return { error: result.error };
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
