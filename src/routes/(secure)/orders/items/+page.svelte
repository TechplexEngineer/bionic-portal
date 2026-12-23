<script lang="ts">
	import { tick } from "svelte";
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import ItemRow from "$lib/components/orders/ItemRow.svelte";
	import { shortDate } from "$lib/orders/format";
	import { itemUrl, searchItems, type ItemView } from "$lib/orders/inventory";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();

	const FILTERS = {
		All: (i: ItemView) => !i.removed,
		"To count": (i: ItemView) => i.toCount,
		"On hand": (i: ItemView) => !i.removed && i.onHand > 0,
		"On the way": (i: ItemView) => !i.removed && i.coming > 0,
		"Not counted": (i: ItemView) => !i.removed && !i.countedDay && i.onHand > 0,
		Removed: (i: ItemView) => i.removed
	};
	type Filter = keyof typeof FILTERS;

	let q = $state("");
	let chosen = $state<Filter>("All");
	let adding = $state(false);
	let newName = $state("");
	let nameField = $state<HTMLInputElement>();
	let searchField: HTMLInputElement;

	const matching = (name: Filter) => data.items.filter(FILTERS[name]);
	const filters = $derived(
		(Object.keys(FILTERS) as Filter[]).filter(
			(name) =>
				(name !== "To count" || data.count) &&
				(name !== "Removed" || (data.canManage && matching(name).length))
		)
	);
	const filter = $derived(filters.includes(chosen) ? chosen : "All");
	const shown = $derived(searchItems(q, matching(filter)));
	const counting = $derived(filter === "To count");
	const alike = $derived(
		newName.trim().length > 2 ? searchItems(newName, matching("All")).slice(0, 3) : []
	);

	const problem = $derived(form && "problem" in form ? form : null);
	const notice = $derived(form && "notice" in form ? form.notice : "");

	const add: SubmitFunction = () => {
		return async ({ result, update }) => {
			await update();
			if (result.type !== "success") return;
			newName = "";
			nameField?.focus();
		};
	};

	const start: SubmitFunction = () => {
		return async ({ result, update }) => {
			await update();
			if (result.type === "success") chosen = "To count";
		};
	};

	const finish: SubmitFunction = ({ cancel }) => {
		const left = matching("To count").length;
		const question = left
			? `Finish the count? ${left} ${left === 1 ? "item is" : "items are"} not counted and will keep the quantity listed.`
			: "Finish the count?";
		if (!confirm(question)) {
			cancel();
			return;
		}
	};

	/** The counted row is gone, so typing goes on in the one that took its place. */
	async function next(at: number) {
		await tick();
		const item = shown[Math.min(at, shown.length - 1)];
		(item ? document.getElementById(`count-${item.id}`) : searchField)?.focus();
	}
</script>

<svelte:head><title>Items</title></svelte:head>

<main class="container-lg py-4">
	<div class="card mb-4">
		<div class="card-body">
			<div class="row align-items-end g-3">
				<div class="col" role="search">
					<label for="q" class="form-label fw-semibold">Do we have…</label>
					<input
						id="q"
						type="search"
						class="form-control form-control-lg"
						autocomplete="off"
						spellcheck="false"
						placeholder="Name, part number, vendor or location"
						bind:value={q}
						bind:this={searchField}
					/>
				</div>
				<div class="col-sm-auto">
					<button
						type="button"
						class="btn btn-lg btn-outline-primary w-100"
						aria-expanded={adding}
						aria-controls="add-item"
						onclick={() => (adding = !adding)}>{adding ? "Close" : "Add inventory"}</button
					>
				</div>
			</div>

			<div id="add-item">
				{#if adding}
					<form method="POST" action="?/add" class="border-top mt-4 pt-3" use:enhance={add}>
						<p class="text-body-secondary">
							For things that aren’t in the order history. Parts we ordered are listed already.
						</p>
						<div class="row g-3">
							<div class="col-md-8">
								<label for="new-name" class="form-label">Name</label>
								<input
									id="new-name"
									name="name"
									class="form-control"
									maxlength="200"
									autocomplete="off"
									required
									bind:value={newName}
									bind:this={nameField}
								/>
							</div>
							<div class="col-md-4">
								<label for="new-qty" class="form-label">How many are there?</label>
								<input
									id="new-qty"
									name="qty"
									class="form-control"
									inputmode="numeric"
									autocomplete="off"
									value="1"
									required
								/>
							</div>
							{#if alike.length}
								<div class="col-12">
									<div class="alert alert-warning py-2 mb-0">
										Already in the list?
										{#each alike as item (item.id)}
											<a class="alert-link d-block" href={itemUrl(item.id)}
												>{item.name} ({item.onHand} on hand)</a
											>
										{/each}
									</div>
								</div>
							{/if}
							<div class="col-md-4">
								<label for="new-part" class="form-label">Part number (optional)</label>
								<input
									id="new-part"
									name="partNumber"
									class="form-control"
									maxlength="100"
									autocomplete="off"
								/>
							</div>
							<div class="col-md-4">
								<label for="new-location" class="form-label">Location (optional)</label>
								<input id="new-location" name="location" class="form-control" maxlength="100" />
							</div>
							<div class="col-md-4">
								<label for="new-notes" class="form-label">Notes (optional)</label>
								<input id="new-notes" name="notes" class="form-control" maxlength="2000" />
							</div>
						</div>
						{#if problem?.problem === "add"}
							<div class="text-danger mt-3" role="alert">{problem.message}</div>
						{/if}
						<button type="submit" class="btn btn-primary mt-3">Add</button>
					</form>
				{/if}
			</div>
		</div>
	</div>

	<div role="status">
		{#if notice}<div class="alert alert-success py-2">{notice}</div>{/if}
	</div>

	{#if data.count}
		{@const { done, total, day, by } = data.count}
		<section class="card mb-4">
			<div class="card-body d-flex flex-wrap align-items-center justify-content-between gap-3">
				<div class="flex-grow-1">
					<h2 class="brand-type h5 mb-1">Inventory count</h2>
					<p class="mb-2">
						{done} of {total} counted. Started {shortDate(day, data.today)} by {by}.
					</p>
					<div
						class="progress"
						role="progressbar"
						aria-label="Items counted"
						aria-valuenow={done}
						aria-valuemin="0"
						aria-valuemax={total}
					>
						<div
							class="progress-bar bg-primary"
							style:width="{total ? (done / total) * 100 : 100}%"
						></div>
					</div>
				</div>
				{#if data.canManage}
					<form method="POST" action="?/finish" use:enhance={finish}>
						<button type="submit" class="btn btn-outline-primary">Finish the count</button>
					</form>
				{/if}
			</div>
		</section>
	{/if}

	<div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
		<div class="nav nav-pills gap-1" role="group" aria-label="Filter items">
			{#each filters as name (name)}
				{@const on = name === filter}
				<button
					type="button"
					class={["nav-link", on && "active"]}
					aria-pressed={on}
					onclick={() => (chosen = name)}
					>{name}
					<span class={["badge ms-1", on ? "text-bg-light" : "text-bg-secondary"]}
						>{matching(name).length}</span
					></button
				>
			{/each}
		</div>
		{#if data.canManage && !data.count}
			<form method="POST" action="?/start" use:enhance={start}>
				<button type="submit" class="btn btn-outline-primary">Start the annual count</button>
			</form>
		{/if}
	</div>

	<div aria-live="polite">
		{#if q.trim()}
			<h2 class="fs-6 fw-normal text-body-secondary mb-3">
				{shown.length
					? `${shown.length} ${shown.length === 1 ? "item" : "items"}, closest match first`
					: `Nothing like “${q.trim()}”${filter === "All" ? "" : ` under ${filter}`}`}
			</h2>
		{/if}
	</div>

	{#if shown.length}
		<ul class="list-group">
			{#each shown as item, n (item.id)}
				<ItemRow
					{item}
					today={data.today}
					{counting}
					problem={problem?.problem === item.id ? problem.message : ""}
					oncounted={() => next(n)}
				/>
			{/each}
		</ul>
	{:else if !q.trim()}
		<p class="text-body-secondary">
			{counting
				? "Everything is counted."
				: filter === "All"
					? "No items yet. Parts show up here once they are ordered."
					: "No items here."}
		</p>
	{/if}
</main>
