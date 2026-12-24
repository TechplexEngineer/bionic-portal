<script lang="ts">
	import { formatUnitPrice, parseMoney, shortDate } from "$lib/orders/format";
	import { draftTotal, TYPE_LABELS, visibleDraft, type Draft } from "$lib/orders/review";

	interface Props {
		draft: Draft;
	}
	let { draft: given }: Props = $props();

	const draft = $derived(visibleDraft(given));
	// With the year, which a wrongly read date often gets wrong.
	const fullDate = (date: string) => shortDate(date, "0000-01-01");
	const price = (text: string) => {
		const cents = parseMoney(text);
		return cents === null ? "" : formatUnitPrice(cents);
	};
	const items = $derived(draft.items.filter((i) => i.name || i.sku));
	const facts = $derived([
		["This email is", TYPE_LABELS[draft.type]],
		...(draft.type === "none"
			? []
			: [
					["Vendor", draft.vendor],
					["Order number", draft.orderNumber],
					...(draft.poNumber ? [["PO number", draft.poNumber]] : []),
					["Order date", draft.orderDate && fullDate(draft.orderDate)]
				]),
		...(draft.parcels.length
			? draft.parcels.flatMap((p) => [
					["Carrier", p.carrier],
					["Tracking number", p.trackingNumber]
				])
			: draft.type === "shipping"
				? [["Tracking number", ""]]
				: []),
		...(draft.type === "order"
			? [
					["Shipping", price(draft.shipping)],
					["Tax", price(draft.tax)],
					...(draft.discount ? [["Discount", price(draft.discount)]] : []),
					["Receipt total", price(draft.total)]
				]
			: [])
	]);
	const total = $derived(draftTotal(draft));
</script>

<dl class="row mb-0">
	{#each facts as [label, value], n (n)}
		<dt class="col-5 col-sm-4">{label}</dt>
		<dd class="col-7 col-sm-8 text-break">{value || "Not found"}</dd>
	{/each}
</dl>
{#if items.length}
	<table class="table align-middle mt-3" style="width: 100%">
		<thead>
			<tr>
				<th scope="col" style="width: 62%">Item</th>
				<th scope="col" class="text-end" style="width: 14%">Qty</th>
				<th scope="col" class="text-end" style="width: 24%">Price each</th>
			</tr>
		</thead>
		<tbody>
			{#each items as item, n (n)}
				<tr>
					<th scope="row" class="fw-normal"
						>{item.name}<span class="d-block small text-body-secondary">{item.sku}</span></th
					>
					<td class={["text-end", item.flag && "bg-warning-subtle"]}>{item.qty}</td>
					<td class="text-end">{price(item.each)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
{#if draft.type === "order" && draft.total}
	<div class={["alert", total.matches ? "alert-success" : "alert-warning"]}>{total.text}</div>
{/if}
