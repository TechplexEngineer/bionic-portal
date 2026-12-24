import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { DbInstance } from "$lib/server/db";
import * as schema from "$lib/server/db/schema";

const Database = createRequire(import.meta.url)("better-sqlite3");

/** In-memory SQLite built from every migration, in the order Wrangler applies them. */
export function createTestDb(): DbInstance {
	const sqlite = new Database(":memory:");
	const migrations = readdirSync("drizzle").filter((name) => name.endsWith(".sql"));
	for (const name of migrations.sort()) sqlite.exec(readFileSync(`drizzle/${name}`, "utf8"));
	sqlite.pragma("foreign_keys = ON");
	return drizzle(sqlite, { schema }) as unknown as DbInstance;
}
