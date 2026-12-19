<script lang="ts">
	import EmailReview from "$lib/components/orders/EmailReview.svelte";
	import type { PageProps } from "./$types";

	let { data, form }: PageProps = $props();
</script>

<svelte:head><title>{data.email.subject || "Order email"}</title></svelte:head>

<main class="container-lg py-4">
	<!-- An admin keeps what they typed while the page refreshes; the version tells if it is too old. -->
	{#key data.isAdmin ? data.email.id : `${data.email.id}/${data.email.version}`}
		<EmailReview
			email={data.email}
			isAdmin={data.isAdmin}
			vendors={data.vendors}
			today={data.today}
			{form}
		/>
	{/key}
</main>
