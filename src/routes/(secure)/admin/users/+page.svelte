<script lang="ts">
	import { enhance } from "$app/forms";
	import TableForObjectArray, {
		type TableColumns
	} from "$lib/components/TableForObjectArray.svelte";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();
	type UserRow = Record<string, unknown>;

	const columns: TableColumns = [
		// { data: "id", title: "ID" },
		{ data: "username", title: "Username" },
		{ data: "role", title: "Role" },
		{ data: "canEmailParents", title: "Can email parents", renderSnippet: emailAccess },
		{ data: "id", title: "Actions", renderSnippet: action }
	];
</script>

{#snippet emailAccess(allowed: boolean, row: UserRow)}
	{#if row.role === "admin"}
		<span class="text-muted">Always</span>
	{:else if row.role === "mentor"}
		<form
			method="POST"
			action="?/setEmailAccess"
			use:enhance={({ formElement }) =>
				async ({ result, update }) => {
					await update({ reset: false });
					// Put the switch back when the change wasn't saved.
					if (result.type !== "success") formElement.allowed.checked = allowed;
				}}
		>
			<input type="hidden" name="id" value={row.id} />
			<div class="form-check form-switch mb-0">
				<input
					class="form-check-input"
					type="checkbox"
					role="switch"
					name="allowed"
					aria-label="{row.username} can email parents"
					checked={allowed}
					disabled={!data.canChangeEmailAccess}
					onchange={(event) => event.currentTarget.form?.requestSubmit()}
				/>
				{allowed ? "On" : "Off"}
			</div>
		</form>
	{:else}
		<span class="text-muted">Not available</span>
	{/if}
{/snippet}

{#snippet action(id: string, row: any)}
	<a href={`/admin/users/${id}`} class="btn btn-primary btn-sm me-1">Edit</a>
	{#if data.canImpersonate}
		<form method="POST" action="?/impersonate" style="display:inline;">
			<input type="hidden" name="id" value={id} />
			<button
				type="submit"
				class="btn btn-secondary btn-sm me-1"
				disabled={row.username?.trim().toLowerCase() === "blake@team4909.org"}>Impersonate</button
			>
		</form>
	{/if}
	<form method="POST" action="?/delete" style="display:inline;">
		<input type="hidden" name="id" value={id} />
		<button
			type="submit"
			class="btn btn-danger btn-sm"
			onclick={(e) => {
				if (!confirm("Are you sure you want to delete this user?")) e.preventDefault();
			}}>Delete</button
		>
	</form>
{/snippet}

<div class="container">
	<div class="d-flex justify-content-between align-items-center mb-3">
		<h1>Users</h1>
		<a href="/admin/users/new" class="btn btn-success">Create User</a>
	</div>
	{#if form?.message}
		<div class="alert alert-danger" role="alert">{form.message}</div>
	{/if}
	<TableForObjectArray data={data.users} {columns} />
	<p class="text-muted small">
		"Can email parents" is off for every mentor until an admin turns it on. Mentors without it don't
		see the Communication tab.
	</p>
</div>
