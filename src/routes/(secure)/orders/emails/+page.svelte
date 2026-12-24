<script lang="ts">
	import { shortDate } from "$lib/orders/format";
	import { DONE_STATUSES, EMAIL_BADGES, type DoneStatus } from "$lib/orders/review";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	const groups = $derived(
		[
			{ title: data.isAdmin ? "Needs your review" : "Waiting for an admin", emails: data.toReview },
			{ title: "Waiting to be read", emails: data.unread },
			{ title: "Done", emails: data.done }
		].filter((g) => g.emails.length)
	);
	const listHref = (status: DoneStatus | null, older = false) => {
		const query = new URLSearchParams({
			...(older && { older: "1" }),
			...(data.vendor && { vendor: data.vendor.id }),
			...(status && { status })
		}).toString();
		return "/orders/emails" + (query && `?${query}`);
	};
	const connection = $derived(data.gmail?.connection);
</script>

<svelte:head
	><title>{data.vendor ? `Emails with ${data.vendor.name}` : "Order emails"}</title></svelte:head
>

<main class="container-lg py-4">
	{#if data.notice}
		<div class={["alert", data.notice.ok ? "alert-success" : "alert-warning"]} role="status">
			{data.notice.text}
		</div>
	{/if}
	{#if data.gmail && (!connection || connection.needsReconnect)}
		<div
			class="alert alert-warning d-flex flex-wrap align-items-center justify-content-between gap-2"
		>
			<span
				>{connection
					? "Gmail needs to be connected again."
					: "Connect the Gmail mailbox that gets the order emails."}</span
			>
			<a class="btn btn-primary" href="/oauth/gmail" data-sveltekit-reload>Connect Gmail</a>
		</div>
	{/if}

	{#if data.vendor}
		<a class="btn btn-link px-0 mb-2" href="/orders/vendors?id={encodeURIComponent(data.vendor.id)}"
			>Back to {data.vendor.name}</a
		>
		<h1 class="brand-type h3 mb-4">Emails with {data.vendor.name}</h1>
	{/if}

	{#if data.status || groups.length}
		<nav class="nav nav-pills gap-1 mb-4" aria-label="Filter by status">
			{#each [null, ...DONE_STATUSES] as status (status)}
				{@const on = status === data.status}
				<a
					class={["nav-link", on && "active"]}
					aria-current={on ? "page" : undefined}
					href={listHref(status)}
					data-sveltekit-noscroll>{status ?? "All"}</a
				>
			{/each}
		</nav>
	{/if}

	{#each groups as group (group.title)}
		<section class="card mb-4">
			<h2 class="card-header brand-type h5 mb-0 py-3">{group.title}</h2>
			<div class="list-group list-group-flush">
				{#each group.emails as email (email.id)}
					<a
						class="list-group-item list-group-item-action py-3"
						href="/orders/emails/{encodeURIComponent(email.id)}"
					>
						<span class="row align-items-center gy-2">
							<span class="col-lg-6 d-flex gap-3">
								<span class="flex-shrink-0" style="width: 56px"
									>{shortDate(email.day, data.today)}</span
								>
								<span class="text-break">
									<span class="d-block fw-semibold">{email.subject || "No subject"}</span>
									<span class="d-block text-body-secondary">{email.from}</span>
								</span>
							</span>
							<span class="col-lg-2"
								><span class="badge {EMAIL_BADGES[email.status]}">{email.status}</span></span
							>
							<span class="col-lg-4 text-body-secondary">{email.result}</span>
						</span>
					</a>
				{/each}
			</div>
		</section>
	{:else}
		<p class="text-body-secondary">
			{data.status
				? "No emails with this status."
				: data.vendor
					? `No emails with ${data.vendor.name} yet.`
					: "No order emails yet."}
		</p>
	{/each}

	{#if data.hasOlder}
		<a class="btn btn-outline-primary" href={listHref(data.status, true)} data-sveltekit-noscroll
			>Show older emails</a
		>
	{/if}
	{#if connection && !connection.needsReconnect}
		<p class="text-body-secondary mt-3 mb-0">Reading the “orders” label of {connection.email}.</p>
	{/if}
</main>
