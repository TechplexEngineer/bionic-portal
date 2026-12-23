<script lang="ts">
	import { tick, untrack } from "svelte";
	import { enhance } from "$app/forms";
	import { beforeNavigate } from "$app/navigation";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { shortDate } from "$lib/orders/format";
	import {
		blankDraft,
		draftTotal,
		EMAIL_BADGES,
		TYPE_LABELS,
		type Draft
	} from "$lib/orders/review";
	import { listed, vendorKey } from "$lib/orders/text";
	import type { Conflict, EmailView } from "$lib/server/orders/review";
	import EmailSource from "./EmailSource.svelte";
	import ReadingFacts from "./ReadingFacts.svelte";
	import ReadingForm from "./ReadingForm.svelte";

	interface Props {
		email: EmailView;
		isAdmin: boolean;
		vendors: { id: string; name: string }[];
		today: string;
		form: { message?: string; conflicts?: Conflict[] } | null;
	}
	let { email: given, isAdmin, vendors, today, form }: Props = $props();

	const draftsOf = (from: EmailView) => (from.drafts.length ? from.drafts : [blankDraft()]);
	// Kept as it was when typing began: what is saved is checked against what this page showed.
	let email = $state.raw(untrack(() => given));
	let drafts = $state<Draft[]>(draftsOf(untrack(() => given)));
	let start = $state.raw(JSON.stringify(draftsOf(untrack(() => given))));
	let saved = false;
	let editing = $state(false);
	let saving = $state(false);
	let failure = $state("");
	/** The type the app is reading this email as again. */
	let rereading = $state("");
	let reread = $state.raw({ ok: true, text: "" });
	/** The form as reading again filled it. */
	let filled = "";
	/** What was typed when it was last saved. */
	let sent = $state("");
	let formBox = $state<HTMLElement>();

	const comparing = $derived(email.conflicts.length > 0 && !editing);
	const typed = $derived(JSON.stringify(drafts));
	/** The answer to the last try stops counting when the admin goes on by hand. */
	let answer = $derived(form);
	const problem = $derived(
		failure ||
			(!answer?.conflicts
				? (answer?.message ?? "")
				: comparing
					? "The order changed since you opened this page. Check it again."
					: "")
	);

	// Until something is typed, a refresh of the page counts here too.
	$effect.pre(() => {
		const next = given;
		untrack(() => {
			if (saving || typed !== start || JSON.stringify(next) === JSON.stringify(email)) return;
			email = next;
			drafts = draftsOf(next);
			start = JSON.stringify(draftsOf(next));
			answer = null;
			failure = "";
		});
	});

	// Without a form in between, the newest differences simply replace the ones shown first.
	const compared = $derived((!editing && answer?.conflicts) || email.conflicts);
	/** Differences found while saving; they no longer count once something else is typed. */
	const found = $derived(!comparing && sent === typed ? (answer?.conflicts ?? []) : []);

	const agreed = (conflicts: Conflict[]) =>
		JSON.stringify(conflicts.map(({ orderId, version }) => ({ orderId, version })));

	const isOff = $derived(drafts.some((d) => d.type === "order" && !draftTotal(d).matches));
	const isNothing = $derived(drafts.length === 1 && drafts[0].type === "none");
	const teachable = $derived(
		vendors.filter((v) =>
			drafts.some((d) => d.type !== "none" && vendorKey(d.vendor) === vendorKey(v.name))
		)
	);

	const submit: SubmitFunction = ({ cancel }) => {
		if (saving) return cancel();
		saving = true;
		failure = "";
		sent = typed;
		return async ({ result, update }) => {
			// An error page would lose what was typed.
			if (result.type === "error") {
				failure = result.error?.message || "Couldn’t save this. Try again.";
			} else {
				// Saving leaves this page, which is fine.
				saved = result.type !== "failure";
				await update({ reset: false });
			}
			saving = false;
		};
	};

	// Only fills the form, so the page's own answer and data stay as they are.
	const submitReread: SubmitFunction<{ drafts: Draft[]; note: string }, { message: string }> = ({
		cancel,
		formData
	}) => {
		const edited = typed !== start && typed !== filled;
		if (saving || (edited && !confirm("Replace what you typed with a new reading?"))) {
			return cancel();
		}
		saving = true;
		rereading = String(formData.get("type"));
		reread = { ok: true, text: "" };
		return async ({ result }) => {
			if (result.type === "success" && result.data) {
				drafts = result.data.drafts;
				filled = typed;
				editing = true;
				answer = null;
				failure = "";
				reread = {
					ok: true,
					text: `Nothing is saved yet. Check the new details, then save. ${result.data.note}`.trim()
				};
			} else {
				const message = result.type === "failure" ? result.data?.message : "";
				reread = { ok: false, text: message || "Couldn’t read this email again. Try again." };
			}
			rereading = "";
			saving = false;
		};
	};

	beforeNavigate(({ cancel, type }) => {
		if (saved || typed === start) return;
		// When the tab closes only the browser itself can ask, and it does after a cancel.
		const stays = type === "leave" || !confirm("You have unsaved changes. Leave this page?");
		if (stays) cancel();
	});

	async function editByHand() {
		editing = true;
		answer = null;
		failure = "";
		await tick();
		formBox?.querySelector("select")?.focus();
	}
</script>

{#snippet differences(conflicts: Conflict[])}
	{#each conflicts as conflict (conflict.orderId)}
		{#if conflicts.length > 1}
			<h4 class="h6">
				{conflict.orderNumber ? `Order ${conflict.orderNumber}` : "Order without a number"}
			</h4>
		{/if}
		<table class="table align-middle" style="width: 100%">
			<thead>
				<tr>
					<th scope="col" style="width: 50%">Detail</th>
					<th scope="col" style="width: 25%">Order now</th>
					<th scope="col" style="width: 25%">This email</th>
				</tr>
			</thead>
			<tbody>
				{#each conflict.changes as change, n (n)}
					<tr>
						<th scope="row" class="fw-normal text-break">{change.field}</th>
						<td>{change.now}</td>
						<td class="fw-semibold bg-warning-subtle">{change.next}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/each}
{/snippet}

<a class="btn btn-link px-0 mb-2" href="/orders/emails">Back to all emails</a>
<div class="d-flex flex-wrap align-items-center gap-3 mb-3">
	<h2 class="brand-type h4 mb-0 text-break">{email.subject || "No subject"}</h2>
	<span class="badge {EMAIL_BADGES[email.status]}">{email.status}</span>
</div>
{#if email.reason}
	<div class="alert alert-warning">{email.reason}</div>
{:else if email.beingRead}
	<div class="alert alert-info">The app is reading this email right now. Reload in a minute.</div>
{:else if email.status === "New"}
	<div class="alert alert-info">The app hasn’t read this email yet.</div>
{/if}

<div class="row g-4">
	<div class="col-lg-5">
		<EmailSource {email} {today} />
	</div>

	<div class="col-lg-7">
		{#if isAdmin}
			<form
				method="POST"
				action="?/reread"
				class="d-flex flex-wrap align-items-center gap-2 mb-3"
				use:enhance={submitReread}
			>
				<span>Wrong type? Read it again as</span>
				{#each ["order", "shipping"] as const as type (type)}
					<button
						type="submit"
						name="type"
						value={type}
						class="btn btn-outline-secondary btn-sm"
						disabled={saving}
					>
						{#if rereading === type}
							<span class="spinner-border spinner-border-sm" aria-hidden="true"></span>
						{/if}
						{TYPE_LABELS[type]}
					</button>
				{/each}
			</form>
			<div role="status">
				{#if rereading}
					<div class="alert alert-info">Reading the email again. This can take a minute.</div>
				{:else if reread.ok && reread.text}
					<div class="alert alert-info">{reread.text}</div>
				{/if}
			</div>
			{#if !reread.ok}
				<div class="alert alert-warning" role="alert">{reread.text}</div>
			{/if}
		{/if}
		{#if comparing}
			<section class="card mb-4" inert={!!rereading}>
				<h3 class="card-header h6 mb-0 py-3">What would change</h3>
				<div class="card-body">
					{@render differences(compared)}
					{#if email.others.length}
						<p>
							This email also has {listed(email.others)}.{isAdmin
								? " “Update order” and “Keep order as it is” both save what it says there."
								: ""}
						</p>
					{/if}
					{#if isAdmin}
						{#if problem}<div class="alert alert-warning" role="alert">{problem}</div>{/if}
						<form
							method="POST"
							action="?/update"
							class="d-flex flex-wrap gap-2"
							use:enhance={submit}
						>
							<input type="hidden" name="version" value={email.version} />
							<input type="hidden" name="confirmed" value={agreed(compared)} />
							<button type="submit" class="btn btn-primary">Update order</button>
							<button type="submit" class="btn btn-outline-primary" formaction="?/keep"
								>Keep order as it is</button
							>
							<button type="button" class="btn btn-outline-secondary" onclick={editByHand}
								>Edit by hand</button
							>
						</form>
					{:else}
						<p class="text-body-secondary mb-0">Only admins can update the order.</p>
					{/if}
				</div>
			</section>
		{:else if isAdmin}
			<section class="card mb-4" bind:this={formBox} inert={!!rereading}>
				<h3 class="card-header h6 mb-0 py-3">What the app read</h3>
				<form class="card-body" method="POST" action="?/save" use:enhance={submit}>
					<input type="hidden" name="version" value={email.version} />
					<input type="hidden" name="readings" value={typed} />
					<input type="hidden" name="confirmed" value={agreed([...email.conflicts, ...found])} />
					{#each drafts.keys() as n (n)}
						<div class={n ? "border-top pt-4 mt-2" : ""}>
							<ReadingForm
								bind:draft={drafts[n]}
								title={drafts.length > 1 ? `Order ${n + 1}` : ""}
								onremove={() => drafts.splice(n, 1)}
							/>
						</div>
					{/each}
					{#if !isNothing}
						<button
							type="button"
							class="btn btn-outline-primary btn-sm mb-4"
							onclick={() => drafts.push(blankDraft())}>Add another order</button
						>
					{/if}

					<div role="status">
						{#if found.length}
							<h4 class="h6">What would change</h4>
							<p class="text-body-secondary">
								The order already says something else. Update it only if this email is right.
							</p>
							{@render differences(found)}
						{/if}
					</div>
					{#if problem}
						<div class="alert alert-warning" role="alert">{problem}</div>
					{/if}
					<div class="d-flex flex-wrap gap-2">
						<button type="submit" class="btn btn-primary"
							>{found.length ? "Update order" : isOff ? "Save anyway" : "Save"}</button
						>
						{#each teachable as vendor (vendor.id)}
							<a
								class="btn btn-outline-secondary"
								href="/orders/vendors?id={encodeURIComponent(vendor.id)}"
								>Instructions for {vendor.name}</a
							>
						{/each}
					</div>
				</form>
			</section>
		{:else}
			<section class="card mb-4">
				<h3 class="card-header h6 mb-0 py-3">What the app read</h3>
				<div class="card-body">
					{#if email.status === "New"}
						<p class="text-body-secondary">Nothing yet.</p>
					{:else}
						{#each drafts as draft, n (n)}
							{#if drafts.length > 1}<h4 class={["h6", n && "border-top pt-4"]}>
									Order {n + 1}
								</h4>{/if}
							<ReadingFacts {draft} />
						{/each}
					{/if}
					<p class="text-body-secondary mb-0">Only admins can correct emails.</p>
				</div>
			</section>
		{/if}

		{#if email.related.emails.length}
			<section class="card">
				<h3 class="card-header h6 mb-0 py-3">{email.related.title}</h3>
				<div class="list-group list-group-flush">
					{#each email.related.emails as other (other.id)}
						<a
							class="list-group-item list-group-item-action d-flex gap-3"
							href="/orders/emails/{encodeURIComponent(other.id)}"
						>
							<span class="flex-shrink-0" style="width: 56px">{shortDate(other.day, today)}</span>
							<span class="text-break"
								><span class="d-block fw-semibold">{other.subject || "No subject"}</span><span
									class="d-block text-body-secondary">{other.result}</span
								></span
							>
						</a>
					{/each}
				</div>
			</section>
		{/if}
	</div>
</div>
