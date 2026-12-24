<script lang="ts">
	import { enhance } from "$app/forms";
	import { invalidateAll } from "$app/navigation";
	import type { SubmitFunction } from "@sveltejs/kit";
	import { SvelteSet } from "svelte/reactivity";
	import { isEmail, splitAddresses } from "$lib/communication/addresses";
	import { people } from "$lib/communication/format";
	import RichTextEditor from "$lib/components/RichTextEditor.svelte";
	import { layoutState } from "../+layout.svelte";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();

	$effect(() => {
		layoutState.pageTitle = "Email parents";
	});

	let subject = $state("");
	let body = $state("");
	let search = $state("");
	let draft = $state("");
	let draftProblem = $state("");
	let additional = $state<string[]>([]);
	let sending = $state(false);
	let dialog = $state<HTMLDialogElement>();
	let messageForm = $state<HTMLFormElement>();
	// Parents are included unless unticked, so someone added while writing isn't missed.
	const excluded = new SvelteSet<string>();

	const selected = $derived(data.parents.filter((parent) => !excluded.has(parent.email)));
	const extra = $derived(
		additional.filter((email) => !selected.some((parent) => parent.email === email))
	);
	const total = $derived(selected.length + extra.length);
	const recipientSummary = $derived(
		`${selected.length} ${selected.length === 1 ? "parent" : "parents"}` +
			(extra.length > 0 ? ` and ${extra.length} additional` : "")
	);
	const shown = $derived.by(() => {
		const query = search.trim().toLowerCase();
		return data.parents.filter((parent) =>
			[parent.name, parent.email, ...parent.students].join(" ").toLowerCase().includes(query)
		);
	});

	function toggle(email: string) {
		if (!excluded.delete(email)) excluded.add(email);
	}

	function toggleAll() {
		if (selected.length < data.parents.length) excluded.clear();
		else for (const parent of data.parents) excluded.add(parent.email);
	}

	/** Moves what was typed into the list. False when an address in it isn't valid. */
	function addDraft(): boolean {
		const addresses = splitAddresses(draft);
		const wrong = addresses.find((address) => !isEmail(address));
		draftProblem = wrong ? `${wrong} isn't a valid email address.` : "";
		if (wrong) return false;
		for (const address of addresses) {
			if (data.parents.some((parent) => parent.email === address)) excluded.delete(address);
			else if (!additional.includes(address)) additional.push(address);
		}
		draft = "";
		return true;
	}

	function review() {
		// An address typed but not added would otherwise be left out without a word.
		if (!addDraft() || !messageForm?.reportValidity()) return;
		dialog?.showModal();
	}

	const submit: SubmitFunction = () => {
		sending = true;
		return async ({ result, update }) => {
			await update({ reset: false, invalidateAll: false });
			// A failed send needs a new message id and the current parent list.
			if (result.type === "failure") await invalidateAll();
			dialog?.close();
			sending = false;
			if (result.type !== "redirect") window.scrollTo({ top: 0 });
		};
	};
</script>

<div class="container">
	<h1 class="mb-3">Email parents</h1>

	{#if form?.message}
		<div class="alert alert-danger" role="alert">{form.message}</div>
	{:else if form?.testSentTo}
		<div class="alert alert-success" role="status">Test sent to {form.testSentTo}.</div>
	{/if}

	<form method="POST" action="?/send" bind:this={messageForm} use:enhance={submit}>
		<!-- Enter in a field presses the first submit button. This one stops it sending a test. -->
		<button type="submit" disabled hidden aria-hidden="true"></button>
		<input type="hidden" name="messageId" value={data.messageId} />
		<input type="hidden" name="body" value={body} />
		{#each selected as parent (parent.email)}
			<input type="hidden" name="parent" value={parent.email} />
		{/each}
		{#each extra as email (email)}
			<input type="hidden" name="additional" value={email} />
		{/each}

		<div class="row g-4">
			<div class="col-lg-7">
				<div class="card shadow-sm">
					<div class="card-header bg-white"><h2 class="h5 mb-0">Message</h2></div>
					<div class="card-body">
						<div class="mb-3">
							<label class="form-label fw-bold" for="from">From</label>
							<input class="form-control" id="from" value={data.from} readonly />
						</div>
						<div class="mb-3">
							<label class="form-label fw-bold" for="subject">Subject</label>
							<input
								class="form-control"
								id="subject"
								name="subject"
								maxlength="200"
								required
								bind:value={subject}
							/>
						</div>
						<div class="fw-bold mb-2" id="body-label">Message</div>
						<RichTextEditor bind:value={body} labelledby="body-label" />
					</div>
				</div>
			</div>

			<div class="col-lg-5">
				<div class="card shadow-sm">
					<div class="card-header bg-white d-flex justify-content-between align-items-center">
						<h2 class="h5 mb-0">Recipients ({total})</h2>
						<button type="button" class="btn btn-link btn-sm" onclick={toggleAll}>
							{selected.length < data.parents.length ? "Select all" : "Deselect all"}
						</button>
					</div>
					<div class="p-3 border-bottom">
						<label class="form-label" for="search">Search parents</label>
						<input
							class="form-control"
							id="search"
							type="search"
							placeholder="Parent, student or email"
							bind:value={search}
						/>
					</div>
					<div class="list-group list-group-flush overflow-auto" style="max-height: 20rem">
						{#each shown as parent (parent.email)}
							<label class="list-group-item d-flex gap-2">
								<input
									class="form-check-input flex-shrink-0"
									type="checkbox"
									checked={!excluded.has(parent.email)}
									onchange={() => toggle(parent.email)}
								/>
								<span class="text-break">
									<span class="fw-bold">{parent.name ?? parent.email}</span>
									<span class="d-block small text-muted">
										Parent of {parent.students.join(", ")}
										{#if parent.name}<br />{parent.email}{/if}
									</span>
								</span>
							</label>
						{:else}
							<p class="text-muted p-3 mb-0">No parents found.</p>
						{/each}
					</div>
					<div class="card-body border-top">
						<label class="form-label fw-bold" for="additional">Additional emails</label>
						<div class="input-group">
							<input
								class="form-control"
								class:is-invalid={draftProblem}
								id="additional"
								placeholder="name@example.com"
								aria-describedby="additional-problem"
								bind:value={draft}
								onkeydown={(event) => {
									if (event.key !== "Enter") return;
									event.preventDefault();
									addDraft();
								}}
							/>
							<button type="button" class="btn btn-outline-secondary" onclick={addDraft}>Add</button
							>
						</div>
						<div class="small text-danger" id="additional-problem" role="alert">{draftProblem}</div>
						{#if extra.length > 0}
							<ul class="list-unstyled d-flex flex-wrap gap-2 mt-2 mb-0">
								{#each extra as email (email)}
									<li class="badge text-bg-light border d-flex align-items-center gap-2">
										<span class="text-break text-wrap">{email}</span>
										<button
											type="button"
											class="btn-close"
											aria-label="Remove {email}"
											onclick={() => (additional = additional.filter((other) => other !== email))}
										></button>
									</li>
								{/each}
							</ul>
						{/if}

						{#if data.unreachable.length > 0}
							<div class="alert alert-warning small mt-3 mb-0">
								{data.unreachable.length === 1
									? "1 student has"
									: `${data.unreachable.length} students have`} no parent email on file, so their
								{data.unreachable.length === 1 ? "family" : "families"} won't get this:
								{data.unreachable.join(", ")}.
							</div>
						{/if}

						<div class="d-grid gap-2 mt-3">
							<button
								type="button"
								class="btn btn-primary fw-bold"
								disabled={sending || total === 0}
								onclick={review}>Review and send to {people(total)}</button
							>
							<button
								type="submit"
								class="btn btn-outline-secondary"
								formaction="?/test"
								disabled={sending}>Send a test to myself</button
							>
						</div>
						<p class="small text-muted text-center mt-2 mb-0">Tests go to {data.testAddress}.</p>
					</div>
				</div>
			</div>
		</div>

		<dialog
			bind:this={dialog}
			class="border-0 rounded shadow p-4"
			aria-labelledby="confirm-title"
			oncancel={(event) => {
				if (sending) event.preventDefault();
			}}
		>
			<h2 class="h4" id="confirm-title">Send this email to {people(total)}?</h2>
			<p class="text-break">
				<strong>Subject:</strong>
				{subject}<br />
				<strong>From:</strong>
				{data.from}<br />
				<strong>To:</strong>
				{recipientSummary}
			</p>
			<p class="text-muted">
				Each person gets their own copy and can't see the others. You can't undo this.
			</p>
			<div class="d-flex justify-content-end gap-2">
				<button
					type="button"
					class="btn btn-outline-secondary"
					disabled={sending}
					onclick={() => dialog?.close()}>Keep editing</button
				>
				<button type="submit" class="btn btn-primary" disabled={sending}>
					{sending ? "Sending..." : `Send to ${people(total)}`}
				</button>
			</div>
		</dialog>
	</form>
</div>
