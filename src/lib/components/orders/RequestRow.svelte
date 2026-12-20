<script lang="ts">
	import type { SubmitFunction } from "@sveltejs/kit";
	import { enhance } from "$app/forms";
	import { ago, daysBetween, shortDate } from "$lib/orders/format";
	import type { RequestView } from "$lib/server/orders/requests";

	interface Props {
		request: RequestView;
		isAdmin: boolean;
		today: string;
		open: boolean;
		/** What the person typed in the edit panel when the server refused it. */
		typed?: {
			item: string;
			qty: string;
			vendor: string;
			part: string;
			url: string;
			notes: string;
		} | null;
		problem?: string;
		ontoggle: () => void;
		onclose: () => void;
	}
	let {
		request: r,
		isAdmin,
		today,
		open,
		typed = null,
		problem = "",
		ontoggle,
		onclose
	}: Props = $props();

	const stamp = $derived(
		daysBetween(r.day, today) < 2 ? ago(r.day, today).toLowerCase() : shortDate(r.day, today)
	);
	const m = $derived(r.maybe);
	const maybeText = $derived(
		m
			? `${isAdmin ? "Is this the " : "This may be the "}${m.name} ordered ${m.date ? shortDate(m.date, today) : "on an order"} (quantity ${m.qty}${m.orderNumber ? `, order ${m.orderNumber}` : ""})${isAdmin ? "?" : ". An admin needs to confirm it."}`
			: ""
	);
	const field = (name: "item" | "qty" | "vendor" | "part" | "url" | "notes") =>
		typed ? typed[name] : name === "qty" ? String(r.qty) : r[name];

	// Saved changes close the panel; a refusal keeps it open with what was typed.
	const saved: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === "success") onclose();
		};
</script>

<article class="list-group-item py-3" id="request-{r.id}">
	<div class="row align-items-center gy-2">
		<div class="col-lg-4">
			{#if r.href}
				<a class="fw-semibold text-break" href={r.href} rel="noopener noreferrer">{r.item}</a>
			{:else}
				<span class="fw-semibold text-break">{r.item}</span>
			{/if}
			<div class="text-body-secondary">{r.by ? `${r.by}, ${stamp}` : stamp}</div>
			{#if r.notes}<div class="text-break">{r.notes}</div>{/if}
		</div>
		<div class="col-3 col-lg-1">Qty {r.qty}</div>
		<div class="col-9 col-lg-2">
			{r.vendor || "No vendor yet"}<span class="d-block text-body-secondary">{r.part}</span>
		</div>
		<div class="col-12 col-lg-2">
			{#if r.needs}<span class="badge text-bg-warning">{r.needs}</span>{/if}
		</div>
		<div class="col-12 col-lg-3 d-flex flex-wrap justify-content-lg-end gap-2">
			{#if isAdmin}
				<form method="POST" action="?/mark" use:enhance>
					<input type="hidden" name="id" value={r.id} />
					<button
						type="submit"
						class="btn btn-outline-secondary btn-sm"
						aria-label="Mark {r.item} as ordered">Mark ordered</button
					>
				</form>
			{/if}
			{#if r.canEdit}
				<form method="GET">
					<input type="hidden" name="edit" value={r.id} />
					<button
						type="submit"
						class="btn btn-outline-primary btn-sm"
						aria-expanded={open}
						aria-label="Edit {r.item}"
						onclick={(e) => {
							e.preventDefault();
							ontoggle();
						}}>Edit</button
					>
				</form>
				<form method="POST" action="?/remove" use:enhance>
					<input type="hidden" name="id" value={r.id} />
					<button type="submit" class="btn btn-outline-danger btn-sm" aria-label="Remove {r.item}"
						>Remove</button
					>
				</form>
			{/if}
		</div>
	</div>
	{#if m}
		<div
			class="alert alert-warning d-flex flex-wrap align-items-center justify-content-between gap-2 mt-3 mb-0 py-2"
		>
			<span>{maybeText}</span>
			{#if isAdmin}
				<span class="d-flex gap-2">
					<form method="POST" action="?/confirm" use:enhance>
						<input type="hidden" name="id" value={r.id} />
						<input type="hidden" name="line" value={m.lineKey} />
						<button type="submit" class="btn btn-primary btn-sm">Yes, ordered</button>
					</form>
					<form method="POST" action="?/reject" use:enhance>
						<input type="hidden" name="id" value={r.id} />
						<input type="hidden" name="line" value={m.lineKey} />
						<button type="submit" class="btn btn-outline-secondary btn-sm">No</button>
					</form>
				</span>
			{/if}
		</div>
	{/if}
	{#if problem}<div class="alert alert-warning mt-3 mb-0" role="alert">{problem}</div>{/if}
	{#if open}
		<form class="border-top mt-3 pt-3" method="POST" action="?/edit" use:enhance={saved}>
			<input type="hidden" name="id" value={r.id} />
			<div class="row g-3 mb-3">
				<div class="col-12 col-md-9">
					<label class="form-label" for="e-item-{r.id}">Item</label>
					<input
						id="e-item-{r.id}"
						name="item"
						type="text"
						class="form-control"
						value={field("item")}
					/>
				</div>
				<div class="col-4 col-md-3">
					<label class="form-label" for="e-qty-{r.id}">Quantity</label>
					<input
						id="e-qty-{r.id}"
						name="qty"
						type="number"
						min="1"
						step="1"
						class="form-control"
						value={field("qty")}
					/>
				</div>
				<div class="col-8 col-md-6">
					<label class="form-label" for="e-vendor-{r.id}">Buy from</label>
					<input
						id="e-vendor-{r.id}"
						name="vendor"
						type="text"
						class="form-control"
						value={field("vendor")}
					/>
				</div>
				<div class="col-12 col-md-6">
					<label class="form-label" for="e-part-{r.id}">Part number</label>
					<input
						id="e-part-{r.id}"
						name="part"
						type="text"
						class="form-control"
						value={field("part")}
					/>
				</div>
				<div class="col-12">
					<label class="form-label" for="e-link-{r.id}">Link</label>
					<input
						id="e-link-{r.id}"
						name="url"
						type="text"
						class="form-control"
						value={field("url")}
					/>
				</div>
				<div class="col-12">
					<label class="form-label" for="e-notes-{r.id}">Notes</label>
					<textarea
						id="e-notes-{r.id}"
						name="notes"
						rows="2"
						class="form-control"
						value={field("notes")}
					></textarea>
				</div>
			</div>
			<button type="submit" class="btn btn-primary">Done</button>
		</form>
	{/if}
</article>
