import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  walletAddress: text("wallet_address").unique().notNull(),
  createdAt: integer("created_at").default(sql`(unixepoch())`),
});

export const apps = sqliteTable("apps", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  name: text("name").notNull(),
  status: text("status").default("draft"), // draft | deployed
  cfScriptName: text("cf_script_name"),
  cfD1Id: text("cf_d1_id"),
  deployedUrl: text("deployed_url"),
  files: text("files"), // JSON: { "index.html": "...", "worker.js": "..." }
  createdAt: integer("created_at").default(sql`(unixepoch())`),
  updatedAt: integer("updated_at").default(sql`(unixepoch())`),
});

export const chatMessages = sqliteTable("chat_messages", {
  id: text("id").primaryKey(),
  appId: text("app_id")
    .notNull()
    .references(() => apps.id),
  role: text("role").notNull(), // user | assistant | tool
  content: text("content").notNull(),
  toolCalls: text("tool_calls"), // JSON, nullable
  createdAt: integer("created_at").default(sql`(unixepoch())`),
});
