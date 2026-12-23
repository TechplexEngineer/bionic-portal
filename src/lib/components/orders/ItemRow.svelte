<script lang="ts">
	import { enhance } from "$app/forms";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { shortDate } from "$lib/orders/format";
	import { comingLine, itemUrl, partsLine, type ItemView } from "$lib/orders/inventory";

	interface Props {
		item: ItemView;
		today: string;
		/** Shows the field for the yearly count. */
		counting?: boolean;
		problem?: string;
		oncounted?: () => void;
	}
	let { item, today, counting = false, problem = "", oncounted }: Props = $props();

	let busy = $state(false);
	const save: SubmitFunction = ({ cancel }) => {
		if (busy) return cancel();
		busy = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			busy = false;
			if (result.type === "success") oncounted?.();
		};
	};
	const coming = $derived(comingLine(item));
</script>

<li class="list-group-item py-3">
	<div class="row align-items-center gy-2">
		<div class="col-md-5">
			<a class="fw-semibold text-break" href={itemUrl(item.id)}>{item.name}</a>
			{#if partsLine(item)}
				<span class="d-block text-body-secondary text-break">{partsLine(item)}</span>
			{/if}
		</div>
		<div class="col-6 col-md-2 text-break">
			{#if item.location}<span class="visually-hidden">Location: </span>{item.location}{/if}
		</div>
		{#if counting}
			<div class="col-md-5">
				<form
					method="POST"
					action="?/count"
					class="d-flex align-items-center justify-content-md-end gap-2"
					use:enhance={save}
				>
					<input type="hidden" name="id" value={item.id} />
					<span class="text-body-secondary">Expected {item.onHand}</span>
					<input
						id="count-{item.id}"
						class="form-control w-25"
						name="qty"
						inputmode="numeric"
						autocomplete="off"
						required
						aria-label="Number of {item.name} counted"
					/>
					<button
						type="submit"
						class="btn btn-primary"
						aria-disabled={busy}
						aria-label="Save the count of {item.name}">Save</button
					>
				</form>
				{#if problem}
					<div class="text-danger small text-md-end mt-1" role="alert">{problem}</div>
				{/if}
			</div>
		{:else}
			<div class="col-6 col-md-2">
				<span class="fs-5 fw-semibold">{item.onHand}</span> on hand
			</div>
			<div class="col-md-3 text-body-secondary">
				{#if coming}<span class="d-block">{coming}</span>{/if}
				{#if item.countedDay}
					Counted {shortDate(item.countedDay, today)}
				{:else if item.onHand}
					Not counted
				{/if}
			</div>
		{/if}
	</div>
</li>
