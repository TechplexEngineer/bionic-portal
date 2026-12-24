<script lang="ts">
	import { tick, untrack } from "svelte";
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { afterNavigate, goto } from "$app/navigation";
	import OrderRow from "$lib/components/orders/OrderRow.svelte";
	import PartResult from "$lib/components/orders/PartResult.svelte";
	import { searchParts } from "$lib/orders/search";
	import type { ShownStatus } from "$lib/orders/types";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();

	const FILTERS: ("All" | ShownStatus)[] = ["All", "Placed", "Shipped", "Delivered", "Unknown"];
	const GROUPS = ["Not here yet", "Delivered", "No delivery update"] as const;

	let q = $state("");
	let filter = $state<(typeof FILTERS)[number]>("All");
	let openId = $state(untrack(() => data.open));
	let announced = $state("");
	let field: HTMLInputElement;
	let filters = $state<HTMLElement>();

	const searching = $derived(q.trim().length > 0);
	const results = $derived(searching ? searchParts(q, data.parts) : []);
	const resultLine = $derived(
		results.length
			? `${results.length}${results.length === 1 ? " part" : " parts"}, closest match first`
			: `Nothing like “${q.trim()}” in the order history`
	);
	const matching = (name: typeof filter) =>
		data.orders.filter((o) => name === "All" || o.shown === name);
	const shown = $derived(matching(filter));
	const groups = $derived(
		GROUPS.map((title) => ({ title, orders: shown.filter((o) => o.group === title) })).filter(
			(g) => g.orders.length
		)
	);

	let before = $state("");
	const openBefore = $derived(before ? data.openDays.filter((day) => day < before).length : 0);
	const openOrders = $derived(`${openBefore} ${openBefore === 1 ? "order" : "orders"}`);
	const bulk = $derived(form && "bulk" in form ? form.bulk : "");

	const arriveBefore: SubmitFunction = ({ cancel }) => {
		if (!confirm(`Mark ${openOrders} as arrived? You can only undo this one order at a time.`)) {
			cancel();
			return;
		}
		return async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === "success") before = "";
		};
	};

	const clear = () => {
		q = "";
		field.focus();
	};

	/** Opens an order in the list and focuses it; one that is not listed is loaded first. */
	async function showOrder(id: string) {
		if (!data.orders.some((o) => o.id === id)) {
			await goto(`/orders?open=${encodeURIComponent(id)}`, { noScroll: true, keepFocus: true });
			return;
		}
		q = "";
		filter = "All";
		openId = id;
		await tick();
		document.getElementById(`order-${id}`)?.querySelector("button")?.focus();
	}

	/** The button that was pressed is gone, and its row may be in another group or filtered out. */
	async function showArrived(id: string, vendor: string, arrived: boolean) {
		announced = "";
		await tick();
		announced = arrived
			? `${vendor} order marked as arrived.`
			: `${vendor} order is no longer marked as arrived.`;
		const button =
			document.getElementById(`order-${id}`)?.querySelector("button") ??
			filters?.querySelector<HTMLElement>("[aria-pressed=true]");
		button?.focus();
	}

	afterNavigate(() => {
		if (data.open && data.orders.some((o) => o.id === data.open)) showOrder(data.open);
	});
</script>

<svelte:head><title>Orders</title></svelte:head>

<!-- Continues the section header, which ends where this begins. -->
<div class="bg-primary text-white pb-4">
	<div class="container-lg" role="search">
		<label for="q" class="form-label fw-semibold">When did we last order…</label>
		<div class="input-group input-group-lg">
			<input
				id="q"
				type="text"
				class="form-control"
				autocomplete="off"
				spellcheck="false"
				placeholder="20DP gear"
				bind:value={q}
				bind:this={field}
			/>
			{#if searching}
				<button type="button" class="btn btn-light border-start" onclick={clear}>Clear</button>
			{/if}
		</div>
	</div>
</div>

<main class="container-lg py-4">
	<div class="visually-hidden" role="status">{announced}</div>
	<div aria-live="polite">
		{#if searching}
			<h2 class="fs-6 fw-normal text-body-secondary mb-3">{resultLine}</h2>
		{/if}
	</div>

	{#if searching}
		{#if results.length}
			<div class="card">
				<ol class="list-group list-group-flush">
					{#each results as { part } (part.key)}
						<PartResult {part} query={q} today={data.today} onopen={showOrder} />
					{/each}
				</ol>
			</div>
		{/if}
	{:else if data.orders.length}
		<div
			class="nav nav-pills gap-1 mb-4"
			role="group"
			aria-label="Filter by status"
			bind:this={filters}
		>
			{#each FILTERS as name (name)}
				{@const on = name === filter}
				<button
					type="button"
					class={["nav-link", on && "active"]}
					aria-pressed={on}
					onclick={() => (filter = name)}
					>{name}
					<span class={["badge ms-1", on ? "text-bg-light" : "text-bg-secondary"]}
						>{matching(name).length}</span
					></button
				>
			{/each}
		</div>

		{#each groups as group (group.title)}
			<section class="card mb-4">
				<h2 class="card-header brand-type h5 mb-0 py-3">{group.title}</h2>
				<div class="list-group list-group-flush">
					{#each group.orders as order (order.id)}
						<OrderRow
							{order}
							today={data.today}
							isAdmin={data.isAdmin}
							open={order.id === openId}
							problem={form && "orderId" in form && form.orderId === order.id
								? (form.message ?? "")
								: ""}
							ontoggle={() => (openId = order.id === openId ? null : order.id)}
							onarrived={(arrived) => showArrived(order.id, order.vendor, arrived)}
						/>
					{/each}
				</div>
			</section>
		{:else}
			<p class="text-body-secondary">No orders with this status.</p>
		{/each}
	{:else}
		<p class="text-body-secondary">
			{data.hasOlder ? "No orders in the last 12 months." : "No orders yet."}
		</p>
	{/if}

	{#if !searching && data.hasOlder}
		<a class="btn btn-outline-primary" href="/orders?older=1" data-sveltekit-noscroll
			>Show older orders</a
		>
	{/if}

	{#if !searching && data.isAdmin && (data.openDays.length || bulk)}
		<section class="card mt-4">
			<div class="card-body">
				<h2 class="h6">Mark old orders as arrived</h2>
				<p class="text-body-secondary">
					For orders that came long ago but never got a delivery update. Tracking numbers are kept.
				</p>
				<form
					method="POST"
					action="/orders?/arrivedBefore"
					class="row g-2 align-items-end"
					use:enhance={arriveBefore}
				>
					<div class="col-auto">
						<label class="form-label" for="before">Ordered before</label>
						<input
							id="before"
							name="before"
							type="date"
							class="form-control"
							max={data.today}
							required
							bind:value={before}
						/>
					</div>
					<div class="col-auto">
						<button type="submit" class="btn btn-outline-primary" disabled={!openBefore}
							>{before ? `Mark ${openOrders} as arrived` : "Mark as arrived"}</button
						>
					</div>
				</form>
				<div role="status">
					{#if bulk}<p class="mt-3 mb-0">{bulk}</p>{/if}
				</div>
			</div>
		</section>
	{/if}
</main>
