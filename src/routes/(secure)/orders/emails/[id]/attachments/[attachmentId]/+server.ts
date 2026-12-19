import { error } from "@sveltejs/kit";
import { requireOrdersUser } from "$lib/server/orders/access";
import { findAttachment } from "$lib/server/orders/review";
import type { RequestHandler } from "./$types";

const INLINE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

/** The name for old readers in plain ASCII, and the real one encoded. */
const disposition = (kind: string, filename: string) => {
	const name = filename.replace(/[\p{Cc}\p{Cs}]/gu, "").trim() || "attachment";
	const plain = name.replace(/[^\w. -]/g, "_");
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
	);
	return `${kind}; filename="${plain}"; filename*=UTF-8''${encoded}`;
};

export const GET: RequestHandler = async ({ locals, params, platform }) => {
	requireOrdersUser(locals);
	const row = await findAttachment(locals.db, params.id, params.attachmentId);
	if (!row) error(404, "This file doesn’t exist.");
	const file = await platform?.env.FORMS_BUCKET.get(row.r2Key);
	if (!file) error(404, "This file wasn’t saved.");

	const inline = INLINE.includes(row.contentType);
	return new Response(file.body as ReadableStream, {
		headers: {
			"Content-Type": inline ? row.contentType : "application/octet-stream",
			"Content-Disposition": disposition(inline ? "inline" : "attachment", row.filename),
			"Content-Length": String(file.size),
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, no-store"
		}
	});
};
