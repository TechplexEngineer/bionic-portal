<script lang="ts">
	import { blankItem, blankParcel, draftTotal, TYPE_LABELS, type Draft } from "$lib/orders/review";

	interface Props {
		draft: Draft;
		/** Shown when an email has several orders. */
		title?: string;
		onremove?: () => void;
	}
	let { draft = $bindable(), title = "", onremove }: Props = $props();

	const uid = $props.id();
	const total = $derived(draftTotal(draft));

	const pickType = (type: string) => {
		draft.type = type as Draft["type"];
		if (type === "order" && !draft.items.length) draft.items.push(blankItem());
		if (type === "shipping" && !draft.parcels.length) draft.parcels.push(blankParcel());
	};
</script>

{#if title}
	<div class="d-flex align-items-center justify-content-between gap-2 mb-3">
		<h4 class="h6 mb-0">{title}</h4>
		<button
			type="button"
			class="btn btn-outline-secondary btn-sm"
			aria-label="Remove {title.toLowerCase()}"
			onclick={onremove}>Remove</button
		>
	</div>
{/if}
<div class="mb-3">
	<label class="form-label" for="{uid}-type">This email is</label>
	<select
		id="{uid}-type"
		class="form-select"
		bind:value={() => draft.type, (type) => pickType(type)}
	>
		{#each Object.entries(TYPE_LABELS) as [type, label] (type)}
			<option value={type}>{label}</option>
		{/each}
	</select>
</div>

{#if draft.type !== "none"}
	<div class="row g-3 mb-4">
		<div class="col-sm-7">
			<label class="form-label" for="{uid}-vendor">Vendor</label>
			<input
				id="{uid}-vendor"
				type="text"
				class="form-control"
				maxlength="100"
				autocomplete="off"
				bind:value={draft.vendor}
			/>
		</div>
		<div class="col-sm-5">
			<label class="form-label" for="{uid}-date">Order date</label>
			<input id="{uid}-date" type="date" class="form-control" bind:value={draft.orderDate} />
		</div>
		<div class="col-sm-7">
			<label class="form-label" for="{uid}-ref">Order number</label>
			<input
				id="{uid}-ref"
				type="text"
				class="form-control"
				maxlength="100"
				autocomplete="off"
				bind:value={draft.orderNumber}
			/>
		</div>
		<div class="col-sm-5">
			<label class="form-label" for="{uid}-po">PO number (optional)</label>
			<input
				id="{uid}-po"
				type="text"
				class="form-control"
				maxlength="100"
				autocomplete="off"
				bind:value={draft.poNumber}
			/>
		</div>
	</div>

	{#if draft.type === "shipping" || draft.parcels.length}
		{#each draft.parcels as parcel, n (n)}
			<div class="row g-3 mb-3">
				<div class="col-sm-4">
					<label class="form-label" for="{uid}-carrier-{n}">Carrier</label>
					<input
						id="{uid}-carrier-{n}"
						type="text"
						class="form-control"
						maxlength="100"
						autocomplete="off"
						bind:value={parcel.carrier}
					/>
				</div>
				<div class={draft.parcels.length > 1 ? "col-8 col-sm-5" : "col-sm-8"}>
					<label class="form-label" for="{uid}-track-{n}">Tracking number</label>
					<input
						id="{uid}-track-{n}"
						type="text"
						class="form-control"
						maxlength="100"
						autocomplete="off"
						bind:value={parcel.trackingNumber}
					/>
				</div>
				{#if draft.parcels.length > 1}
					<div class="col-4 col-sm-3 d-flex align-items-end">
						<button
							type="button"
							class="btn btn-outline-secondary w-100"
							aria-label="Remove parcel {parcel.trackingNumber || n + 1}"
							onclick={() => draft.parcels.splice(n, 1)}>Remove</button
						>
					</div>
				{/if}
			</div>
		{/each}
		<button
			type="button"
			class="btn btn-outline-primary btn-sm mb-4"
			onclick={() => draft.parcels.push(blankParcel())}>Add parcel</button
		>
	{/if}
{/if}

{#if draft.type === "order"}
	<div>
		<h4 class="h6 mb-3">Items</h4>
		{#each draft.items as item, n (n)}
			<div class="border-top py-3">
				<div class="row g-2">
					<div class="col-12">
						<label class="form-label small mb-1" for="{uid}-name-{n}">Item</label>
						<input
							id="{uid}-name-{n}"
							type="text"
							class="form-control"
							maxlength="300"
							autocomplete="off"
							bind:value={item.name}
						/>
					</div>
					<div class="col-12 col-sm-4">
						<label class="form-label small mb-1" for="{uid}-sku-{n}">Part number</label>
						<input
							id="{uid}-sku-{n}"
							type="text"
							class="form-control"
							maxlength="100"
							autocomplete="off"
							bind:value={item.sku}
						/>
					</div>
					<div class="col-3 col-sm-2">
						<label class="form-label small mb-1" for="{uid}-qty-{n}">Qty</label>
						<input
							id="{uid}-qty-{n}"
							type="text"
							inputmode="numeric"
							class={["form-control", item.flag && "border-warning bg-warning-subtle"]}
							autocomplete="off"
							aria-describedby={item.flag ? `${uid}-flag-${n}` : undefined}
							bind:value={item.qty}
							oninput={() => (item.flag = "")}
						/>
					</div>
					<div class="col-5 col-sm-3">
						<label class="form-label small mb-1" for="{uid}-each-{n}">Price each</label>
						<input
							id="{uid}-each-{n}"
							type="text"
							inputmode="decimal"
							class="form-control"
							autocomplete="off"
							bind:value={item.each}
						/>
					</div>
					<div class="col-4 col-sm-3 d-flex align-items-end">
						<button
							type="button"
							class="btn btn-outline-secondary w-100"
							aria-label="Remove {item.name || `item ${n + 1}`}"
							onclick={() => draft.items.splice(n, 1)}>Remove</button
						>
					</div>
					{#if item.flag}
						<div class="col-12 small text-warning-emphasis" id="{uid}-flag-{n}">{item.flag}</div>
					{/if}
				</div>
			</div>
		{/each}
		<button
			type="button"
			class="btn btn-outline-primary btn-sm mb-4"
			onclick={() => draft.items.push(blankItem("1"))}>Add item</button
		>
		<div class="row g-3 mb-3">
			{#each [["shipping", "Shipping"], ["tax", "Tax"], ["discount", "Discount"], ["total", "Receipt total"]] as const as [field, label] (field)}
				<div class="col-6 col-sm-3">
					<label class="form-label" for="{uid}-{field}">{label}</label>
					<input
						id="{uid}-{field}"
						type="text"
						inputmode="decimal"
						class="form-control"
						autocomplete="off"
						bind:value={draft[field]}
					/>
				</div>
			{/each}
		</div>
		<div class={["alert", total.matches ? "alert-success" : "alert-warning"]} role="status">
			{total.text}
		</div>
	</div>
{/if}
