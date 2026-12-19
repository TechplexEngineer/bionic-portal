<script lang="ts">
	import { untrack } from "svelte";
	import { enhance } from "$app/forms";
	import RequestForm from "$lib/components/orders/RequestForm.svelte";
	import RequestRow from "$lib/components/orders/RequestRow.svelte";
	import { ago, daysBetween, shortDate } from "$lib/orders/format";
	import { STATUS_BADGES } from "$lib/orders/status";
	import type { ShownStatus } from "$lib/orders/types";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();

	let openId = $state<string | null>(untrack(() => data.edit));

	const stamp = (day: string) =>
		daysBetween(day, data.today) < 2
			? ago(day, data.today).toLowerCase()
			: shortDate(day, data.today);
	const badge = (status: string) => STATUS_BADGES[status as ShownStatus] ?? "text-bg-secondary";

	const added = $derived(form && "notice" in form ? form : null);
	const refused = $derived(form && "values" in form && !("requestId" in form) ? form : null);
	const removed = $derived(form && "removed" in form ? form.removed : null);
	const problemFor = (id: string) =>
		form && "requestId" in form && form.requestId === id ? form : null;
</script>

<svelte:head><title>Purchase requests</title></svelte:head>

<main class="container-lg py-4">
	<RequestForm
		parts={data.parts}
		today={data.today}
		notice={added?.notice ?? ""}
		noticeId={added?.added ?? ""}
		values={refused?.values ?? null}
		errors={refused?.errors ?? null}
		message={refused?.message ?? ""}
	/>

	<section class="card mb-4">
		<h2 class="card-header brand-type h5 mb-0 py-3">Waiting to be ordered</h2>
		{#if !data.waiting.length && !removed}
			<p class="card-body text-body-secondary mb-0">Nothing is waiting to be ordered.</p>
		{/if}
		<div class="list-group list-group-flush">
			{#if removed}
				<article class="list-group-item py-3">
					<div class="d-flex align-items-center justify-content-between gap-2">
						<span class="text-body-secondary text-break" role="status"
							>Removed “{removed.item}”.</span
						>
						<form method="POST" action="?/restore" use:enhance>
							<input type="hidden" name="id" value={removed.id} />
							<button
								type="submit"
								class="btn btn-outline-secondary btn-sm"
								aria-label="Put back {removed.item}">Undo</button
							>
						</form>
					</div>
				</article>
			{/if}
			{#each data.waiting as request (request.id)}
				{@const bad = problemFor(request.id)}
				<RequestRow
					{request}
					isAdmin={data.isAdmin}
					today={data.today}
					open={openId === request.id}
					typed={bad && "values" in bad ? bad.values : null}
					problem={bad?.message ?? ""}
					ontoggle={() => (openId = openId === request.id ? null : request.id)}
					onclose={() => (openId = null)}
				/>
			{/each}
		</div>
	</section>

	{#if data.ordered.length}
		<section class="card mb-4">
			<h2 class="card-header brand-type h5 mb-0 py-3">Ordered</h2>
			<div class="list-group list-group-flush">
				{#each data.ordered as o (o.id)}
					<article class="list-group-item py-3">
						<div class="row align-items-center gy-2">
							<div class="col-lg-4">
								<span class="fw-semibold text-break">{o.item}</span><span
									class="d-block text-body-secondary">{o.by ? `${o.by}, ` : ""}{stamp(o.day)}</span
								>
							</div>
							<div class="col-3 col-lg-1">Qty {o.qty}</div>
							<div class="col-9 col-lg-4">
								<span class="d-block">{o.where}</span><span class="d-block text-body-secondary"
									>{o.note}</span
								>
							</div>
							<div class="col-6 col-lg-2">
								<span class="badge {badge(o.status)}">{o.status}</span>
							</div>
							<div class="col-6 col-lg-1 text-end">
								{#if data.isAdmin}
									<form method="POST" action="?/undo" use:enhance>
										<input type="hidden" name="id" value={o.id} />
										<input type="hidden" name="seen" value={o.seen} />
										<button
											type="submit"
											class="btn btn-outline-secondary btn-sm"
											aria-label="Move {o.item} back to waiting">Undo</button
										>
									</form>
								{/if}
								{#if (problemFor(o.id)?.message ?? "") !== ""}
									<div class="text-danger small mt-1" role="alert">{problemFor(o.id)?.message}</div>
								{/if}
							</div>
						</div>
					</article>
				{/each}
			</div>
		</section>
	{/if}
</main>
