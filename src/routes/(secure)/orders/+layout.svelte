<script lang="ts">
	import { enhance } from "$app/forms";
	import { invalidateAll } from "$app/navigation";
	import { page } from "$app/state";
	import type { SubmitFunction } from "@sveltejs/kit";
	import "../../../styles/orders.css";
	import type { LayoutProps } from "./$types";

	let { data, children }: LayoutProps = $props();

	const TABS = [
		["Orders", "/orders"],
		["Items", "/orders/items"],
		["Requests", "/orders/requests"],
		["Emails", "/orders/emails"],
		["Vendors", "/orders/vendors"]
	];
	const path = $derived(page.url.pathname);
	const onOrders = $derived(path === "/orders");
	const isCurrent = (href: string) =>
		href === "/orders" ? onOrders : path === href || path.startsWith(`${href}/`);
	const showsGmail = $derived(onOrders || isCurrent("/orders/emails"));

	type Outcome = { ok: boolean; message: string };
	let checking = $state(false);
	let outcome = $state<Outcome | null>(null);

	// The action belongs to the Orders page, so its result is shown here instead of going there.
	const checkNow: SubmitFunction = ({ cancel }) => {
		if (checking) return cancel();
		checking = true;
		outcome = null;
		return async ({ result }) => {
			let message = "";
			if (result.type === "success" || result.type === "failure") {
				message = result.data?.message ?? "";
			} else if (result.type === "error") message = result.error?.message ?? "";
			const ok = result.type === "success";
			await invalidateAll();
			outcome = { ok, message: message || (ok ? "" : "Couldn’t check Gmail. Try again.") };
			checking = false;
		};
	};
</script>

<div class="orders-theme bg-body-tertiary min-vh-100">
	<header class={["bg-primary text-white", onOrders ? "pt-4 pb-3" : "py-4"]}>
		<div class="container-lg">
			<div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
				<div class="d-flex flex-wrap align-items-center column-gap-4 row-gap-2">
					<img src="/team-4909-white.svg" alt="4909 Billerica Bionics" width="143" height="72" />
					<h1 class="brand-type h2 mb-0">Bionics orders</h1>
					<nav class="d-flex flex-wrap column-gap-3" aria-label="Orders">
						{#each TABS as [label, href] (href)}
							<a
								class={[
									"link-light py-2",
									isCurrent(href) ? "fw-semibold" : "text-decoration-none"
								]}
								{href}
								aria-current={isCurrent(href) ? "page" : undefined}
								>{label}
								{#if label === "Emails" && data.isAdmin && data.toReview}<span
										class="badge text-bg-warning"
										>{data.toReview} <span class="visually-hidden">to review</span></span
									>{/if}</a
							>
						{/each}
					</nav>
				</div>
				<div class="d-flex align-items-center gap-3">
					{#if showsGmail}
						<span aria-live="polite">{checking ? "Checking Gmail…" : data.checkedText}</span>
						{#if data.isAdmin}
							<form method="POST" action="/orders?/check" use:enhance={checkNow}>
								<button
									type="submit"
									class={["btn btn-outline-light", checking && "disabled"]}
									aria-disabled={checking}>Check now</button
								>
							</form>
						{/if}
					{:else}
						<span>{data.name}</span>
					{/if}
				</div>
			</div>
			<div role="status">
				{#if showsGmail && outcome?.message}
					<div class={["alert py-2 mt-3 mb-0", outcome.ok ? "alert-success" : "alert-warning"]}>
						{outcome.message}
					</div>
				{/if}
			</div>
		</div>
	</header>
	{@render children()}
</div>
