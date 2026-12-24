<script lang="ts">
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { formatCents, formatUnitPrice, shortDate } from "$lib/orders/format";
	import { STATUS_BADGES } from "$lib/orders/status";
	import type { OrderView } from "$lib/server/orders/queries";

	interface Props {
		order: OrderView;
		today: string;
		isAdmin: boolean;
		open: boolean;
		problem: string;
		ontoggle: () => void;
		/** After the list was loaded again, which may have moved or removed this row. */
		onarrived: (arrived: boolean) => void;
	}
	let { order, today, isAdmin, open, problem, ontoggle, onarrived }: Props = $props();

	const arrive =
		(arrived: boolean): SubmitFunction =>
		() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === "success") onarrived(arrived);
		};

	const money = (cents: number | null) => (cents === null ? "" : formatCents(cents));
</script>

<article class="list-group-item py-2" id="order-{order.id}">
	<div class="row align-items-center gy-2">
		<div class="col-lg-7">
			<button
				type="button"
				class="btn border-0 w-100 text-start d-flex align-items-center gap-3 px-0"
				aria-expanded={open}
				onclick={ontoggle}
			>
				<svg
					aria-hidden="true"
					class="flex-shrink-0"
					width="14"
					height="14"
					viewBox="0 0 14 14"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					style="transform: {open ? 'rotate(90deg)' : 'none'}"><path d="M5 2l5 5-5 5"></path></svg
				>
				<span class="flex-shrink-0" style="width: 56px"
					>{order.date ? shortDate(order.date, today) : "No date"}</span
				>
				<span>
					<span class="d-block fw-semibold">{order.vendor}</span>
					{#if order.orderNumber}
						<span class="d-block small text-body-secondary">Order {order.orderNumber}</span>
					{/if}
					<span class="d-block text-body-secondary">{order.summary}</span>
				</span>
			</button>
		</div>
		<div class="col-4 col-lg-1">
			<span class="badge {STATUS_BADGES[order.shown]}">{order.shown}</span>
		</div>
		<div class="col-5 col-lg-3 small ps-lg-4">
			{#each order.parcels as parcel, n (n)}
				{#if parcel.url}
					<a class="d-block" href={parcel.url} target="_blank" rel="noopener noreferrer"
						>{parcel.label}</a
					>
				{:else}
					<span class="d-block">{parcel.label}</span>
				{/if}
				<span class="d-block text-body-secondary">{parcel.note}</span>
			{/each}
			{#if order.note}<span class="text-body-secondary">{order.note}</span>{/if}
		</div>
		<div class="col-3 col-lg-1 text-end fw-semibold ps-0">{money(order.totalCents)}</div>
	</div>
	{#if open}
		<div class="pt-2 pb-3">
			{#if order.items.length}
				<div class="table-responsive border rounded">
					<table class="table table-striped align-middle mb-0" style="width: 100%">
						<thead>
							<tr>
								<th scope="col" style="width: 58%">Item</th>
								<th scope="col" class="text-end" style="width: 10%">Qty</th>
								<th scope="col" class="text-end" style="width: 16%">Each</th>
								<th scope="col" class="text-end" style="width: 16%">Total</th>
							</tr>
						</thead>
						<tbody>
							{#each order.items as item, n (n)}
								<tr>
									<th scope="row" class="fw-normal"
										>{item.name}<span class="d-block small text-body-secondary">{item.sku}</span
										></th
									>
									<td class="text-end">{item.qty}</td>
									<td class="text-end"
										>{item.unitCents === null ? "" : formatUnitPrice(item.unitCents)}</td
									>
									<td class="text-end">{money(item.totalCents)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				<p class="text-body-secondary mb-0">No items found for this order yet.</p>
			{/if}
			<div class="d-flex flex-wrap align-items-center gap-2 mt-3">
				<span class="text-body-secondary me-2"
					>{order.orderNumber ? `Order ${order.orderNumber}` : "No order number"}{order.poNumber
						? `, PO ${order.poNumber}`
						: ""}</span
				>
				{#if order.receipt}
					<a
						class="btn btn-outline-secondary btn-sm"
						href="/orders/emails/{order.receipt.emailId}/attachments/{order.receipt.attachmentId}"
						data-sveltekit-reload>Receipt (PDF)</a
					>
				{/if}
				{#if isAdmin && order.correctEmailId}
					<a class="btn btn-outline-primary btn-sm" href="/orders/emails/{order.correctEmailId}"
						>Correct this order</a
					>
				{/if}
				{#if isAdmin && order.canMarkArrived}
					<form method="POST" action="/orders?/arrived" use:enhance={arrive(true)}>
						<input type="hidden" name="id" value={order.id} />
						<button type="submit" class="btn btn-outline-primary btn-sm">Mark as arrived</button>
					</form>
				{:else if isAdmin && order.canUndoArrived}
					<form method="POST" action="/orders?/undoArrived" use:enhance={arrive(false)}>
						<input type="hidden" name="id" value={order.id} />
						<button type="submit" class="btn btn-outline-secondary btn-sm">Undo arrival</button>
					</form>
				{/if}
			</div>
			{#if problem}<div class="alert alert-warning mt-3 mb-0" role="alert">{problem}</div>{/if}
			{#if order.emails.length}
				<h3 class="h6 mt-4 mb-2">Emails about this order</h3>
				<ul class="list-unstyled mb-0">
					{#each order.emails as email (email.id)}
						<li class="d-flex gap-3 py-1">
							<span class="flex-shrink-0" style="width: 56px">{shortDate(email.day, today)}</span
							><span
								><a href="/orders/emails/{email.id}">{email.subject}</a><span
									class="d-block text-body-secondary">{email.did}</span
								></span
							>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}
</article>
