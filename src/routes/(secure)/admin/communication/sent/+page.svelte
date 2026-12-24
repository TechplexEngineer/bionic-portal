<script lang="ts">
	import { resolve } from "$app/paths";
	import { formatDateTime } from "$lib/communication/format";
	import { layoutState } from "../../+layout.svelte";
	import type { PageProps } from "./$types";

	let { data }: PageProps = $props();

	$effect(() => {
		layoutState.pageTitle = "Sent messages";
	});
</script>

<div class="container">
	<div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
		<h1>Sent messages</h1>
		<a href={resolve("/admin/communication")} class="btn btn-primary">New message</a>
	</div>

	{#if data.messages.length === 0}
		<p class="text-muted">No messages yet.</p>
	{:else}
		<div class="card shadow-sm">
			<div class="table-responsive">
				<table class="table align-middle mb-0">
					<thead class="table-light">
						<tr>
							<th scope="col">Subject</th>
							<th scope="col">Sent by</th>
							<th scope="col">Date</th>
							<th scope="col">Recipients</th>
							<th scope="col">Opened</th>
						</tr>
					</thead>
					<tbody>
						{#each data.messages as message (message.id)}
							<tr>
								<th scope="row">
									<a href={resolve(`/admin/communication/sent/${message.id}`)}>{message.subject}</a>
								</th>
								<td>{message.sentByEmail}</td>
								<td>{formatDateTime(message.createdAt)}</td>
								<td>{message.recipients}</td>
								<td>
									{#if message.status === "failed"}
										<span class="badge text-bg-danger">Failed to send</span>
									{:else if message.status === "pending"}
										<span class="badge text-bg-warning">Not confirmed</span>
									{:else}
										{message.opened} of {message.recipients}
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
		<p class="text-muted small mt-2">
			Open counts are estimates. Some mail apps block images, and others load them before anyone
			reads the email.
		</p>
	{/if}
</div>
