<script lang="ts">
	import type { SubmitFunction } from "@sveltejs/kit";
	import { untrack } from "svelte";
	import { enhance } from "$app/forms";
	import { ago, formatUnitPrice, shortDate } from "$lib/orders/format";
	import { readLink, WCP } from "$lib/orders/links";
	import { searchParts } from "$lib/orders/search";
	import type { Part } from "$lib/orders/search";

	interface Props {
		parts: Part[];
		today: string;
		/** "Added “x”." after a request was added. */
		notice?: string;
		/** Changes with every request added, so the same words show the notice again. */
		noticeId?: string;
		/** What the person typed, kept when the server refused it. */
		values?: { item: string; qty: string; vendor: string; part: string } | null;
		errors?: { item?: string; qty?: string } | null;
		message?: string;
	}
	let {
		parts,
		today,
		notice = "",
		noticeId = "",
		values = null,
		errors = null,
		message = ""
	}: Props = $props();

	const QTY = /^[1-9]\d{0,3}$/;

	let entry = $state(untrack(() => values?.item ?? ""));
	let qty = $state(untrack(() => values?.qty ?? "1"));
	let vendorTyped = $state<string | null>(untrack(() => (values ? values.vendor : null)));
	let partNumber = $state(untrack(() => values?.part ?? ""));
	let pick = $state("");
	let typed = $state(false);
	let ready = $state(false);

	$effect(() => {
		ready = true;
	});
	$effect(() => {
		noticeId;
		notice;
		typed = false;
	});

	const link = $derived(readLink(entry));
	const found = $derived(link ? [] : searchParts(entry, parts));
	const picked = $derived(found.find((x) => x.part.key === pick));
	const best = $derived(picked ?? (found[0] && found[0].score >= 0.7 ? found[0] : null));
	const vendor = $derived(vendorTyped ?? best?.part.vendor ?? "");
	const suggested = $derived(!!best && vendor === best.part.vendor);
	const qtyBad = $derived(!QTY.test(qty.trim()));
	const askPart = $derived(!!link && link.vendor === WCP);
	// A part number picked from past purchases goes along while the vendor stays the one it came from.
	const pickedPart = $derived(picked && vendor === picked.part.vendor ? picked.part.sku : "");
	const lastOrdered = (part: Part) => {
		const last = part.purchases[0];
		return last.date ? ago(last.date, today).toLowerCase() : "";
	};

	function use(part: Part) {
		entry = part.name;
		pick = part.key;
		vendorTyped = null;
		typed = true;
	}
	const submitted: SubmitFunction =
		() =>
		async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === "success") {
				entry = "";
				qty = "1";
				vendorTyped = null;
				partNumber = "";
				pick = "";
			}
		};
</script>

{#if notice && !typed}
	<div class="alert alert-success" role="status">{notice}</div>
{/if}

<section class="card mb-4">
	<h2 class="card-header brand-type h5 mb-0 py-3">Request a part</h2>
	<form class="card-body" method="POST" action="?/add" use:enhance={submitted}>
		<div class="mb-3">
			<label class="form-label fw-semibold" for="r-item">What do you need?</label>
			<input
				id="r-item"
				name="item"
				type="text"
				class={["form-control form-control-lg", errors?.item && "is-invalid"]}
				autocomplete="off"
				bind:value={entry}
				oninput={() => {
					pick = "";
					typed = true;
				}}
				aria-describedby="r-item-help"
			/>
			{#if errors?.item}<div class="invalid-feedback">{errors.item}</div>{/if}
			<div id="r-item-help" class="form-text">
				Describe it in any words, or paste a link. You can add details later.
			</div>
		</div>

		{#if found.length}
			<div class="mb-3">
				<h3 class="h6">Ordered before</h3>
				<div class="list-group">
					{#each found.slice(0, 3) as { part } (part.key)}
						{@const on = part.key === pick}
						{@const last = part.purchases[0]}
						<button
							type="button"
							class={[
								"list-group-item list-group-item-action text-body",
								on && "border-primary bg-primary-subtle"
							]}
							aria-pressed={on}
							onclick={() => use(part)}
						>
							<span class="row align-items-center gy-1">
								<span class="col-md-7"
									><span class="d-block fw-semibold">{part.name}</span><span
										class="d-block text-body-secondary">{part.vendor}, {part.sku}</span
									></span
								>
								<span class="col-md-5"
									><span class="d-block"
										>{last.date ? `Last ordered ${lastOrdered(part)}` : "Ordered, no date"}</span
									><span class="d-block text-body-secondary"
										>{last.date
											? `${shortDate(last.date, today)}, `
											: ""}{last.qty}{last.unitCents === null
											? ""
											: ` at ${formatUnitPrice(last.unitCents)}`}</span
									></span
								>
							</span>
						</button>
					{/each}
				</div>
			</div>
		{/if}

		<div class="row g-3 mb-3">
			<div class="col-4 col-md-2">
				<label class="form-label" for="r-qty">Quantity</label>
				<input
					id="r-qty"
					name="qty"
					type="number"
					min="1"
					step="1"
					class={["form-control", qtyBad && "is-invalid"]}
					value={qty}
					oninput={(e) => (qty = e.currentTarget.value)}
				/>
				{#if qtyBad}<div class="invalid-feedback">Enter 1 or more.</div>{/if}
			</div>
			{#if !link}
				<div class="col-8 col-md-5">
					<label class="form-label" for="r-vendor">Buy from (optional)</label>
					<input
						id="r-vendor"
						name="vendor"
						type="text"
						class="form-control"
						value={vendor}
						oninput={(e) => (vendorTyped = e.currentTarget.value)}
					/>
					{#if suggested && best}
						<div class="form-text">
							Suggested from {picked ? "your pick" : "the closest match"}{best.part.purchases[0]
								.date
								? `, last ordered ${lastOrdered(best.part)}`
								: ""}.
						</div>
					{/if}
				</div>
				<input type="hidden" name="part" value={pick ? pickedPart : typed ? "" : partNumber} />
			{:else}
				<div class="col-8 col-md-4">
					<div class="mb-2">Buy from</div>
					<div class="py-2 fw-semibold">{link.vendor}</div>
				</div>
			{/if}
			{#if askPart}
				<div class="col-12 col-md-6">
					<label class="form-label" for="r-part">Part number</label>
					<input
						id="r-part"
						name="part"
						type="text"
						class="form-control"
						bind:value={partNumber}
						aria-describedby="r-part-help"
					/>
					<div id="r-part-help" class="form-text">
						A West Coast Products page can list several parts. Find the number next to the one you
						want, like WCP-S020.
					</div>
				</div>
			{/if}
		</div>
		{#if message && !errors?.item && !errors?.qty}
			<div class="alert alert-warning" role="alert">{message}</div>
		{/if}
		<button type="submit" class="btn btn-primary" disabled={ready && !entry.trim()}
			>Add request</button
		>
	</form>
</section>
