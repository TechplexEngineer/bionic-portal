import type { DbInstance } from "$lib/server/db";

type Statement = PromiseLike<unknown>;

/** Runs statements atomically on D1 (`db.batch`); otherwise (tests) runs them in order. */
export async function runBatch(db: DbInstance, statements: Statement[]): Promise<void> {
	if (statements.length === 0) return;
	const batchable = db as unknown as { batch?: (statements: Statement[]) => Promise<unknown> };
	if (typeof batchable.batch === "function") {
		await batchable.batch(statements);
		return;
	}
	for (const statement of statements) await statement;
}

/** D1 allows 100 bound parameters a query, so split lists before `inArray`. */
export function inChunks<T>(values: T[], size = 90): T[][] {
	const chunks: T[][] = [];
	for (let i = 0; i < values.length; i += size) chunks.push(values.slice(i, i + size));
	return chunks;
}
