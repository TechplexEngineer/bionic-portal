<script lang="ts">
	import { ago, formatUnitPrice, shortDate } from "$lib/orders/format";
	import { highlight, type Part, type Purchase } from "$lib/orders/search";

	interface Props {
		part: Part;
		query: string;
		today: string;
		onopen: (orderId: string) => void;
	}
	let { part, query, today, onopen }: Props = $props();

	const last = $derived(part.purchases[0]);
	const day = (p: Purchase) => (p.date ? shortDate(p.date, today) : "No date");
</script>

<li class="list-group-item p-3">
	<div class="row g-3">
		<div class="col-md-8 col-lg-9">
			<h3 class="h5 mb-1">
				{#each highlight(part.name, query) as word, n (n)}<span
						class={word.hit ? "mark px-0" : ""}
						style="white-space: pre-wrap">{word.text}</span
					>{/each}
			</h3>
			<p class="text-body-secondary mb-2">
				{[part.vendor, part.sku].filter(Boolean).join(", ")}
			</p>
			<div class="d-flex flex-wrap align-items-center gap-2">
				<span class="text-body-secondary"
					>{part.purchases.length === 1
						? "Ordered once:"
						: `Ordered ${part.purchases.length} times:`}</span
				>
				{#each part.purchases as p (p.orderId)}
					<button
						type="button"
						class="btn btn-outline-primary btn-sm"
						aria-label={p.date
							? `Open the ${day(p)} order, quantity ${p.qty}`
							: `Open the order without a date, quantity ${p.qty}`}
						onclick={() => onopen(p.orderId)}>{day(p)} ({p.qty})</button
					>
				{/each}
			</div>
		</div>
		<div class="col-md-4 col-lg-3">
			<div class="small text-body-secondary">Last ordered</div>
			<div class="fs-4 fw-semibold lh-sm">{last.date ? ago(last.date, today) : "No date"}</div>
			<div>
				{last.date ? `${day(last)}, ` : ""}{last.qty}{last.unitCents === null
					? ""
					: ` at ${formatUnitPrice(last.unitCents)}`}
			</div>
		</div>
	</div>
</li>
