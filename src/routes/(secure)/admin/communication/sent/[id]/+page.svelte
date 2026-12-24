<script lang="ts">
	import { resolve } from "$app/paths";
	import { formatDateTime } from "$lib/communication/format";
	import { layoutState } from "../../../+layout.svelte";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	$effect(() => {
		layoutState.pageTitle = data.message.subject;
	});

	type Filter = "all" | "opened" | "unopened";
	let filter = $state<Filter>("all");

	const opened = $derived(data.recipients.filter((recipient) => recipient.openCount > 0));
	const unopened = $derived(data.recipients.filter((recipient) => recipient.openCount === 0));
	const shown = $derived({ all: data.recipients, opened, unopened }[filter]);
	const filters = $derived<[Filter, string][]>([
		["all", `All ${data.recipients.length}`],
		["opened", `Opened ${opened.length}`],
		["unopened", `Not opened ${unopened.length}`]
	]);
</script>

<div class="container">
	<a href={resolve("/admin/communication/sent")}>Back to sent messages</a>
	<h1 class="mt-2 text-break">{data.message.subject}</h1>
	<p class="text-muted">
		Sent by {data.message.sentByEmail} from {data.message.fromEmail} on
		{formatDateTime(data.message.createdAt)}
	</p>

	{#if data.message.status === "failed"}
		<div class="alert alert-danger">{data.message.error}</div>
	{:else if data.message.status === "pending"}
		<div class="alert alert-warning">
			This message hasn't been confirmed as sent. If it stays this way, check Brevo before sending
			it again.
		</div>
	{/if}

	<div class="row g-4">
		<div class="col-lg-7">
			<div class="card shadow-sm">
				<div
					class="card-header bg-white d-flex flex-wrap justify-content-between align-items-center gap-2"
				>
					<h2 class="h5 mb-0">Opened by {opened.length} of {data.recipients.length}</h2>
					<div class="btn-group" role="group" aria-label="Filter recipients">
						{#each filters as [value, label] (value)}
							<button
								type="button"
								class="btn btn-sm btn-outline-secondary"
								class:active={filter === value}
								aria-pressed={filter === value}
								onclick={() => (filter = value)}>{label}</button
							>
						{/each}
					</div>
				</div>
				<div class="table-responsive">
					<table class="table align-middle mb-0">
						<thead class="table-light">
							<tr>
								<th scope="col">Recipient</th>
								<th scope="col">Status</th>
								<th scope="col">First opened</th>
								<th scope="col">Opens</th>
							</tr>
						</thead>
						<tbody>
							{#each shown as recipient (recipient.id)}
								<tr>
									<td class="text-break">
										<div class="fw-bold">{recipient.name ?? recipient.email}</div>
										<div class="small text-muted">
											{#if recipient.name}{recipient.email}<br />{/if}
											{recipient.source === "additional"
												? "Additional email"
												: `Parent of ${recipient.studentNames}`}
										</div>
									</td>
									<td>
										{#if recipient.openCount > 0}
											<span class="badge text-bg-success">Opened</span>
										{:else}
											<span class="badge text-bg-secondary">Not opened</span>
										{/if}
									</td>
									<td>
										{recipient.firstOpenedAt ? formatDateTime(recipient.firstOpenedAt) : "Not yet"}
									</td>
									<td>{recipient.openCount}</td>
								</tr>
							{:else}
								<tr><td colspan="4" class="text-muted">Nobody here.</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
				<div class="card-footer bg-white text-muted small">
					"Not opened" can also mean the mail app blocked images or the address bounced. Some mail
					apps load images before anyone reads the email.
				</div>
			</div>
		</div>
		<div class="col-lg-5">
			<div class="card shadow-sm">
				<div class="card-header bg-white"><h2 class="h5 mb-0">Message</h2></div>
				<div class="card-body text-break">
					<!-- Cleaned by cleanHtml before it was saved. -->
					<!-- eslint-disable-next-line svelte/no-at-html-tags -->
					{@html data.message.bodyHtml}
				</div>
			</div>
		</div>
	</div>
</div>
