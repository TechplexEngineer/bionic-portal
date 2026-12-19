<script lang="ts">
	import { shortDate } from "$lib/orders/format";

	interface Props {
		email: {
			id: string;
			from: string;
			day: string;
			body: string;
			files: { id: string; filename: string; isPdf: boolean; missing: boolean }[];
			gmailUrl: string | null;
		};
		today: string;
	}
	let { email, today }: Props = $props();

	const filesLabel = $derived(
		email.files.every((f) => f.isPdf)
			? "PDF"
			: email.files.some((f) => f.isPdf)
				? "Files"
				: "Picture"
	);
	let picked = $state<"files" | "email" | null>(null);
	const tab = $derived(email.files.length ? (picked ?? "files") : "email");
	const tabs = $derived([
		...(email.files.length ? [["files", filesLabel] as const] : []),
		["email", "Email"] as const
	]);
</script>

<section class="card">
	<div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
		<h3 class="h6 mb-0">What was sent</h3>
		<div class="btn-group btn-group-sm" role="group" aria-label="Source">
			{#each tabs as [id, label] (id)}
				<button
					type="button"
					class={["btn", id === tab ? "btn-primary" : "btn-outline-primary"]}
					aria-pressed={id === tab}
					onclick={() => (picked = id)}>{label}</button
				>
			{/each}
		</div>
	</div>
	<div class="card-body">
		{#if tab === "files"}
			{#each email.files as file, n (file.id)}
				{@const url = `/orders/emails/${encodeURIComponent(email.id)}/attachments/${encodeURIComponent(file.id)}`}
				<div class={n ? "mt-4" : ""}>
					{#if file.missing}
						<p class="text-body-secondary mb-0">
							The app doesn’t have the file {file.filename}.{email.gmailUrl
								? " Open the email in Gmail to see it."
								: ""}
						</p>
					{:else if file.isPdf}
						<iframe
							class="d-block w-100 border bg-white shadow-sm"
							style="height: 60vh; min-height: 420px"
							src="{url}#navpanes=0&view=FitH"
							title={file.filename}
						></iframe>
						<a
							class="btn btn-outline-secondary btn-sm mt-3"
							href={url}
							target="_blank"
							rel="noopener">Open PDF</a
						>
					{:else}
						<a href={url} target="_blank" rel="noopener"
							><img class="img-fluid border shadow-sm" src={url} alt={file.filename} /></a
						>
					{/if}
				</div>
			{/each}
		{:else}
			<div class="small text-body-secondary text-break">
				From {email.from || "an unknown sender"}, {shortDate(email.day, today)}
			</div>
			<p class="mt-3 mb-0 text-break" style="white-space: pre-line">
				{email.body || "This email has no text."}
			</p>
		{/if}
		{#if email.gmailUrl}
			<a
				class="btn btn-outline-secondary btn-sm mt-3"
				href={email.gmailUrl}
				target="_blank"
				rel="noopener noreferrer">Open in Gmail</a
			>
		{/if}
	</div>
</section>
