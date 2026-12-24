<script lang="ts">
	import { tick, untrack } from "svelte";
	import { enhance } from "$app/forms";
	import { goto } from "$app/navigation";
	import type { SubmitFunction } from "@sveltejs/kit";
	import type { TrialResult } from "$lib/server/orders/vendors";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	const cur = $derived(data.vendors.find((v) => v.id === data.currentId) ?? null);

	let from = $state("");
	let senderDecides = $state(false);
	let text = $state("");
	let notice = $state("");
	let message = $state("");
	let tried = $state<TrialResult[] | null>(null);
	let busy = $state(false);
	let into = $state("");

	const others = $derived(data.vendors.filter((v) => v.id !== cur?.id));

	// A different vendor starts from what is saved; edits and results belong to one vendor.
	let shownId: string | null = null;
	$effect.pre(() => {
		const c = cur;
		if (c && c.id !== shownId) {
			shownId = c.id;
			untrack(() => {
				from = c.from;
				senderDecides = c.senderDecides;
				text = c.text;
				notice = message = into = "";
				tried = null;
			});
		}
	});

	const unchanged = $derived(
		!!cur &&
			text.trim() === cur.text &&
			from.trim() === cur.from &&
			senderDecides === cur.senderDecides
	);
	const changed = $derived((tried ?? []).filter((r) => r.state === "changed").length);
	const triedLine = $derived(
		`Tried on ${tried?.length ?? 0}${tried?.length === 1 ? " email: " : " emails: "}${changed ? `${changed} would change` : "no changes"}`
	);
	const statusOf = (s: TrialResult["state"]) =>
		s === "changed"
			? (["text-bg-info", "Would change"] as const)
			: s === "same"
				? (["text-bg-secondary", "No change"] as const)
				: (["text-bg-warning", "Couldn’t be read this time"] as const);

	const edited = () => {
		notice = message = "";
		tried = null;
	};
	const open = (id: string) => goto(`?id=${encodeURIComponent(id)}`, { noScroll: true });

	const remove: SubmitFunction = ({ cancel }) => {
		const c = cur;
		if (busy || !c) return cancel();
		const target = others.find((v) => v.id === into);
		const question = target
			? `Move everything from ${c.name} to ${target.name} and remove ${c.name}? This can’t be undone.`
			: `Remove ${c.name}? This can’t be undone.`;
		if (!confirm(question)) {
			cancel();
			return;
		}
		busy = true;
		notice = message = "";
		return async ({ result, update }) => {
			if (result.type === "success") {
				await update();
				if (target) await goto(`?id=${encodeURIComponent(target.id)}`, { noScroll: true });
				// Showing the next vendor clears the notice, so wait for that first.
				await tick();
				notice = (result.data as { removed: string }).removed;
			} else if (result.type === "failure") {
				message = (result.data as { message?: string })?.message ?? "That didn’t work. Try again.";
			} else if (result.type === "error") {
				message = result.error?.message ?? "That didn’t work. Try again.";
			}
			busy = false;
		};
	};

	const submit: SubmitFunction = ({ action, cancel }) => {
		if (busy) return cancel();
		busy = true;
		notice = message = "";
		tried = null;
		const trying = action.search === "?/try";
		return async ({ result, update }) => {
			if (result.type === "success") {
				const d = result.data as {
					notice?: string;
					from?: string;
					tried?: { results: TrialResult[] };
				};
				if (d.notice) notice = d.notice;
				if (d.from !== undefined) from = d.from;
				if (d.tried) tried = d.tried.results;
			} else if (result.type === "failure") {
				message = (result.data as { message?: string })?.message ?? "That didn’t work. Try again.";
			} else if (result.type === "error") {
				message = result.error?.message ?? "That didn’t work. Try again.";
			}
			// Keep what was typed; only a save changes what the list shows.
			if (!trying && result.type === "success") await update({ reset: false });
			busy = false;
		};
	};
</script>

<svelte:head><title>Vendor instructions</title></svelte:head>

<main class="container-lg py-4">
	<div role="status">
		{#if notice}
			<div class="alert alert-success">{notice}</div>
		{/if}
	</div>
	{#if message}
		<div class="alert alert-warning" role="alert">{message}</div>
	{/if}
	{#if !data.vendors.length}
		<p class="text-body-secondary">
			No vendors yet. They appear here after the first order email is read.
		</p>
	{:else if cur}
		<div class="row g-4">
			<div class="col-lg-4">
				<section class="card">
					<h2 class="card-header brand-type h5 mb-0 py-3">Vendors</h2>
					<div class="list-group list-group-flush">
						{#each data.vendors as v (v.id)}
							<button
								type="button"
								class={[
									"list-group-item list-group-item-action py-3",
									v.id === cur.id && "bg-primary-subtle"
								]}
								onclick={() => open(v.id)}
								aria-pressed={v.id === cur.id}
							>
								<span class="d-flex align-items-center justify-content-between gap-2"
									><span class="fw-semibold">{v.name}</span>{#if v.waiting}<span
											class="badge text-bg-warning">{v.waiting} to review</span
										>{/if}</span
								>
								<span class="d-block text-body-secondary"
									>{v.text ? "Has instructions" : "No instructions"}</span
								>
							</button>
						{/each}
					</div>
				</section>
			</div>

			<div class="col-lg-8">
				<section class="card">
					<div
						class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2 py-3"
					>
						<h2 class="brand-type h5 mb-0">{cur.name}</h2>
						<a
							class="btn btn-outline-primary btn-sm"
							href="/orders/emails?vendor={encodeURIComponent(cur.id)}">See all emails</a
						>
					</div>
					<div class="card-body">
						{#if !data.isAdmin}
							<dl class="mb-0">
								<dt>Emails come from</dt>
								<dd class="mb-3">
									{cur.from || "None yet."}
									{#if cur.senderDecides}
										<div class="text-body-secondary">
											Always used for emails from these senders.
										</div>
									{/if}
								</dd>
								<dt>Instructions for reading these emails</dt>
								<dd class="mb-3">{cur.text || "None yet."}</dd>
							</dl>
							<p class="text-body-secondary mb-0">
								{cur.by ? `Last changed by ${cur.by}. ` : ""}Only admins can change instructions.
							</p>
						{:else}
							<form method="POST" use:enhance={submit}>
								<input type="hidden" name="id" value={cur.id} />
								<div class="mb-3">
									<label class="form-label fw-semibold" for="v-from">Emails come from</label>
									<input
										id="v-from"
										name="from"
										type="text"
										class="form-control"
										bind:value={from}
										oninput={edited}
										aria-describedby="v-from-help"
									/>
									<div id="v-from-help" class="form-text">
										Separate several addresses or domains with commas.
									</div>
									<div class="form-check mt-2">
										<input
											id="v-decides"
											name="senderDecides"
											type="checkbox"
											class="form-check-input"
											bind:checked={senderDecides}
											onchange={edited}
											aria-describedby="v-decides-help"
										/>
										<label class="form-check-label" for="v-decides"
											>Always use this vendor for emails from these senders</label
										>
										<div id="v-decides-help" class="form-text">
											Even when an email names another vendor. Leave this off for a shop system that
											sends for several vendors.
										</div>
									</div>
								</div>
								<div class="mb-3">
									<label class="form-label fw-semibold" for="v-text"
										>Instructions for reading these emails</label
									>
									<textarea
										id="v-text"
										name="text"
										rows="5"
										class="form-control"
										bind:value={text}
										oninput={edited}
										aria-describedby="v-text-help"
									></textarea>
									<div id="v-text-help" class="form-text">
										Explain it the way you would to a new teammate, like where to find the order
										number or what the quantity counts.
									</div>
								</div>
								<div class="d-flex flex-wrap align-items-center gap-2">
									<button
										type="submit"
										formaction="?/save"
										class="btn btn-primary"
										disabled={unchanged || busy}>Save</button
									>
									<button
										type="submit"
										formaction="?/try"
										class="btn btn-outline-primary"
										disabled={busy}>{busy ? "Trying…" : "Try on past emails"}</button
									>
									<span class="text-body-secondary ms-sm-2"
										>{cur.by ? `Last changed by ${cur.by}` : ""}</span
									>
								</div>
							</form>

							{#if tried}
								<div class="border-top mt-4 pt-4">
									{#if tried.length}
										<h3 class="h6" role="status">{triedLine}</h3>
										<p class="text-body-secondary">This is a trial run. No orders have changed.</p>
									{:else}
										<p class="mb-0" role="status">No past emails from this vendor to try yet.</p>
									{/if}
									<div class="list-group">
										{#each tried as r (r.emailId)}
											{@const [badge, label] = statusOf(r.state)}
											<div class="list-group-item py-3">
												<div
													class="d-flex flex-wrap align-items-center justify-content-between gap-2"
												>
													<span
														><span class="fw-semibold">{r.subject}</span><span
															class="text-body-secondary">, {r.day}</span
														></span
													><span class={["badge", badge]}>{label}</span>
												</div>
												{#if r.changes.length}
													<table class="table align-middle mt-3 mb-0" style="width: 100%">
														<thead
															><tr
																><th scope="col" style="width: 40%">Detail</th><th
																	scope="col"
																	style="width: 30%">Read before</th
																><th scope="col" style="width: 30%">Read now</th></tr
															></thead
														>
														<tbody>
															{#each r.changes as c (c.field)}
																<tr
																	><th scope="row" class="fw-normal">{c.field}</th><td
																		>{c.before}</td
																	><td class="fw-semibold">{c.after}</td></tr
																>
															{/each}
														</tbody>
													</table>
												{/if}
											</div>
										{/each}
									</div>
								</div>
							{/if}
						{/if}
					</div>
				</section>

				{#if data.isAdmin}
					<section class="card mt-4">
						<h2 class="card-header brand-type h5 mb-0 py-3">Remove vendor</h2>
						<div class="card-body">
							{#if cur.orders && !others.length}
								<p class="mb-0">
									{cur.name} has orders and there is no other vendor to move them to.
								</p>
							{:else}
								<form method="POST" action="?/remove" use:enhance={remove}>
									<input type="hidden" name="id" value={cur.id} />
									<p>
										{cur.orders
											? `${cur.name} has ${cur.orders} ${cur.orders === 1 ? "order" : "orders"}. Choose the correct vendor to move them to.`
											: `${cur.name} has no orders.`}
									</p>
									{#if others.length}
										<div class="mb-3">
											<label class="form-label fw-semibold" for="v-into">Merge into</label>
											<select
												id="v-into"
												name="into"
												class="form-select"
												bind:value={into}
												required={cur.orders > 0}
											>
												<option value="">{cur.orders ? "Choose a vendor" : "Don’t merge"}</option>
												{#each others as v (v.id)}
													<option value={v.id}>{v.name}</option>
												{/each}
											</select>
											<div class="form-text">
												Orders, emails and “Emails come from” move there. Its instructions stay as
												they are.
											</div>
										</div>
									{/if}
									<button
										type="submit"
										class="btn btn-outline-danger"
										disabled={busy || (cur.orders > 0 && !into)}>Remove {cur.name}</button
									>
								</form>
							{/if}
						</div>
					</section>
				{/if}
			</div>
		</div>
	{/if}
</main>
