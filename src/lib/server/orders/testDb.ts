import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { DbInstance } from "$lib/server/db";
import * as schema from "$lib/server/db/schema";

const Database = createRequire(import.meta.url)("better-sqlite3");

const supportingTables = `
CREATE TABLE user (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
	role TEXT NOT NULL DEFAULT 'user', mentor_approved INTEGER NOT NULL DEFAULT 1);
CREATE TABLE students (userid TEXT NOT NULL UNIQUE, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
	parent_names TEXT, parent_emails TEXT, phone TEXT, parent_phone TEXT, dietary_restrictions TEXT,
	intolerance_level TEXT, graduation_year TEXT, tshirt_size TEXT, custom_fields TEXT,
	current_grade TEXT, gender TEXT, date_of_birth TEXT, hidden INTEGER NOT NULL DEFAULT 0,
	UNIQUE (first_name, last_name));
CREATE TABLE mentor_profiles (user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id),
	first_name TEXT NOT NULL, last_name TEXT NOT NULL, phone TEXT NOT NULL, company TEXT NOT NULL,
	tshirt_size TEXT NOT NULL, first_alumni TEXT NOT NULL);
CREATE TABLE kv_store (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL,
	updated_at INTEGER DEFAULT CURRENT_TIMESTAMP NOT NULL);
`;

const ordersMigrations = [
	"0022_orders",
	"0023_vendor_sender_decides",
	"0023_inventory",
	"0025_order_po_and_original_readings"
].map((name) => readFileSync(`drizzle/${name}.sql`, "utf8"));

/** In-memory SQLite with the orders tables; `.batch` is absent so `runBatch` runs in order. */
export function createTestDb(): DbInstance {
	const sqlite = new Database(":memory:");
	sqlite.pragma("foreign_keys = ON");
	sqlite.exec(supportingTables);
	for (const migration of ordersMigrations) sqlite.exec(migration);
	return drizzle(sqlite, { schema }) as unknown as DbInstance;
}

export function addUser(db: DbInstance, role: string, email?: string) {
	const id = crypto.randomUUID();
	const username = email ?? `${id}@example.org`;
	const sqlite = (
		db as unknown as { $client: { prepare: (sql: string) => { run: (...a: unknown[]) => void } } }
	).$client;
	sqlite
		.prepare("INSERT INTO user (id, username, password_hash, role) VALUES (?, ?, 'x', ?)")
		.run(id, username, role);
	return { id, username, role };
}
