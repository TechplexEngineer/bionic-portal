<script lang="ts">
	import { enhance } from "$app/forms";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { formatUnitPrice, shortDate } from "$lib/orders/format";
	import {
		comingLine,
		itemUrl,
		partsLine,
		searchItems,
		similarItems,
		type ItemView
	} from "$lib/orders/inventory";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	const item = $derived(data.item);
	const coming = $derived(comingLine(item));
	const WHERE = {
		received: ["Received", "text-bg-primary"],
		coming: ["On the way", "text-bg-info"],
		unconfirmed: ["Not confirmed", "text-bg-secondary"]
	} as const;

	let mergeQuery = $state("");
	const candidates = $derived(
		mergeQuery.trim()
			? searchItems(mergeQuery, data.others).slice(0, 8)
			: similarItems(item, data.others)
	);

	let busy = $state(false);
	let outcome = $state<{ ok: boolean; message: string } | null>(null);

	/** Every form here: asks first when there is a question, then shows what happened on top. */
	const submit =
		({ question = "", keep = false } = {}): SubmitFunction =>
		({ cancel }) => {
			if (busy || (question && !confirm(question))) {
				cancel();
				return;
			}
			busy = true;
			outcome = null;
			return async ({ result, update }) => {
				await update({ reset: !keep });
				// An ordered part gets its own address with its first change.
				if (result.type === "success" && result.data?.id !== page.params.id) {
					await goto(itemUrl(String(result.data?.id)), {
						replaceState: true,
						noScroll: true,
						keepFocus: true
					});
				}
				busy = false;
				if (result.type === "success") {
					outcome = { ok: true, message: result.data?.notice ?? "Saved." };
					if (!keep) mergeQuery = "";
				} else if (result.type === "failure") {
					outcome = { ok: false, message: result.data?.message ?? "Couldn’t save. Try again." };
				}
			};
		};

	const mergeQuestion = (other: ItemView) =>
		`Merge “${other.name}” into “${item.name}”? They become one item with ${item.onHand + other.onHand} on hand, and later orders of either one go there. Check that both are counted the same way, in pieces or in packs.`;
</script>

<svelte:head><title>{item.name}</title></svelte:head>

<main class="container-lg py-4">
	<a href="/orders/items">All items</a>
	<h2 class="mt-2 mb-1 text-break">{item.name}</h2>
	<p class="text-body-secondary text-break mb-3">{partsLine(item)}</p>

	<div class="sticky-top" role="status">
		{#if outcome}
			<div class={["alert py-2", outcome.ok ? "alert-success" : "alert-warning"]}>
				{outcome.message}
			</div>
		{/if}
	</div>

	{#if item.removed}
		<div class="alert alert-secondary d-flex align-items-center justify-content-between gap-2">
			This item was removed from the inventory.
			{#if data.canManage}
				<form method="POST" action="?/restore" use:enhance={submit()}>
					<button type="submit" class="btn btn-outline-secondary btn-sm">Put back</button>
				</form>
			{/if}
		</div>
	{/if}

	<div class="row g-4">
		<div class="col-lg-6">
			<section class="card h-100">
				<div class="card-body">
					<p class="mb-0"><span class="display-5 fw-semibold">{item.onHand}</span> on hand</p>
					<p class="text-body-secondary">
						{#if coming}<span class="d-block">{coming}</span>{/if}
						{item.countedDay
							? `Counted ${shortDate(item.countedDay, data.today)} by ${item.countedBy}`
							: "Not counted. This is everything we received, less what was marked as used."}
					</p>

					<form method="POST" action="?/adjust" class="border-top pt-3 mb-3" use:enhance={submit()}>
						<h3 class="h6">Use or add some</h3>
						<div class="row g-2">
							<div class="col-4 col-sm-3">
								<input
									name="qty"
									class="form-control"
									inputmode="numeric"
									autocomplete="off"
									value="1"
									required
									aria-label="How many to use or add"
								/>
							</div>
							<div class="col-8 col-sm-9">
								<input
									name="note"
									class="form-control"
									maxlength="200"
									placeholder="What for? (optional)"
									aria-label="What for? (optional)"
								/>
							</div>
						</div>
						<div class="d-flex gap-2 mt-2">
							<button type="submit" name="how" value="use" class="btn btn-primary">Use</button>
							<button type="submit" name="how" value="add" class="btn btn-outline-primary"
								>Add</button
							>
						</div>
					</form>

					<form method="POST" action="?/count" class="border-top pt-3" use:enhance={submit()}>
						<h3 class="h6">Correct the count</h3>
						<div class="row g-2">
							<div class="col-4 col-sm-3">
								<input
									name="qty"
									class="form-control"
									inputmode="numeric"
									autocomplete="off"
									required
									aria-label="Number counted"
								/>
							</div>
							<div class="col-8 col-sm-9">
								<input
									name="note"
									class="form-control"
									maxlength="200"
									placeholder="Note (optional)"
									aria-label="Note about the count (optional)"
								/>
							</div>
						</div>
						<button type="submit" class="btn btn-outline-primary mt-2">Save the count</button>
					</form>
				</div>
			</section>
		</div>

		<div class="col-lg-6">
			<section class="card h-100">
				<h3 class="card-header brand-type h5 mb-0 py-3">Details</h3>
				<form method="POST" action="?/edit" class="card-body" use:enhance={submit({ keep: true })}>
					<label for="name" class="form-label">Name</label>
					<input
						id="name"
						name="name"
						class="form-control mb-3"
						maxlength="200"
						required
						value={item.name}
					/>
					<div class="row g-3 mb-3">
						<div class="col-sm-6">
							<label for="location" class="form-label">Location</label>
							<input
								id="location"
								name="location"
								class="form-control"
								maxlength="100"
								value={item.location}
							/>
						</div>
						<div class="col-sm-6">
							<label for="partNumber" class="form-label">Our part number</label>
							<input
								id="partNumber"
								name="partNumber"
								class="form-control"
								maxlength="100"
								value={item.partNumber}
							/>
						</div>
					</div>
					<label for="notes" class="form-label">Notes</label>
					<textarea
						id="notes"
						name="notes"
						class="form-control"
						rows="3"
						maxlength="2000"
						value={item.notes}
					></textarea>
					<button type="submit" class="btn btn-outline-primary mt-3">Save details</button>
				</form>
			</section>
		</div>
	</div>

	{#if item.parts.length || data.canManage}
		<section class="card mt-4">
			<h3 class="card-header brand-type h5 mb-0 py-3">Same part, different vendors</h3>
			{#if item.parts.length}
				<ul class="list-group list-group-flush">
					{#each item.parts as part (`${part.vendorId}~${part.key}`)}
						<li
							class="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2"
						>
							<span class="text-break"
								>{part.name}
								<span class="d-block text-body-secondary"
									>{[part.vendor, part.sku].filter(Boolean).join(" ")}</span
								></span
							>
							{#if data.canSeparate}
								<form
									method="POST"
									action="?/separate"
									use:enhance={submit({
										question: `Make “${part.name}” from ${part.vendor} an item of its own again?`
									})}
								>
									<input type="hidden" name="vendorId" value={part.vendorId} />
									<input type="hidden" name="key" value={part.key} />
									<button
										type="submit"
										class="btn btn-outline-secondary btn-sm"
										aria-label="Separate {part.name} from {part.vendor}">Separate</button
									>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if data.canManage && !item.removed}
				<div class={["card-body", item.parts.length && "border-top"]}>
					<label for="merge-q" class="form-label fw-semibold"
						>Merge another item into this one</label
					>
					<input
						id="merge-q"
						type="search"
						class="form-control"
						autocomplete="off"
						placeholder="Search for the other item"
						bind:value={mergeQuery}
					/>
					<p class="form-text">
						Use this for the same part under another name or from another vendor. Later orders of
						either one are added here.
					</p>
					{#if candidates.length}
						{#if !mergeQuery.trim()}<h4 class="h6">These look similar</h4>{/if}
						<ul class="list-group">
							{#each candidates as other (other.id)}
								<li
									class="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2"
								>
									<span class="text-break"
										><a href={itemUrl(other.id)}>{other.name}</a>
										<span class="d-block text-body-secondary"
											>{[partsLine(other), `${other.onHand} on hand`]
												.filter(Boolean)
												.join(", ")}</span
										></span
									>
									<form
										method="POST"
										action="?/merge"
										use:enhance={submit({ question: mergeQuestion(other) })}
									>
										<input type="hidden" name="from" value={other.id} />
										<button
											type="submit"
											class="btn btn-outline-primary btn-sm"
											aria-label="Merge {other.name} into this item">Merge</button
										>
									</form>
								</li>
							{/each}
						</ul>
					{:else if mergeQuery.trim()}
						<p class="text-body-secondary mb-0">Nothing like “{mergeQuery.trim()}”.</p>
					{/if}
				</div>
			{/if}
		</section>
	{/if}

	{#if data.purchases.length}
		<section class="card mt-4">
			<h3 class="card-header brand-type h5 mb-0 py-3">Orders</h3>
			<div class="table-responsive">
				<table class="table mb-0">
					<thead>
						<tr>
							<th scope="col">Date</th>
							<th scope="col">Vendor</th>
							<th scope="col">Quantity</th>
							<th scope="col">Price each</th>
							<th scope="col">Status</th>
						</tr>
					</thead>
					<tbody>
						{#each data.purchases as p, n (n)}
							<tr>
								<td
									><a href="/orders?open={encodeURIComponent(p.orderId)}"
										>{p.day ? shortDate(p.day, data.today) : "No date"}</a
									></td
								>
								<td>{p.vendor}</td>
								<td>{p.qty}</td>
								<td>{p.unitCents === null ? "" : formatUnitPrice(p.unitCents)}</td>
								<td><span class="badge {WHERE[p.where][1]}">{WHERE[p.where][0]}</span></td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</section>
	{/if}

	{#if data.log.length}
		<section class="card mt-4">
			<h3 class="card-header brand-type h5 mb-0 py-3">History</h3>
			<ul class="list-group list-group-flush">
				{#each data.log as entry (entry.id)}
					<li class="list-group-item">
						<span class="text-break">{entry.did}{entry.note ? `: ${entry.note}` : ""}</span>
						<span class="d-block text-body-secondary"
							>{entry.by}, {shortDate(entry.day, data.today)}</span
						>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.canManage && !item.removed}
		<form
			method="POST"
			action="?/remove"
			class="mt-4"
			use:enhance={submit({
				question: `Remove “${item.name}” from the inventory? You can put it back later.`
			})}
		>
			<button type="submit" class="btn btn-outline-danger">Remove from the inventory</button>
		</form>
	{/if}
</main>
