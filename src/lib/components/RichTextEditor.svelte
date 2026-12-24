<script lang="ts">
	import { cleanHtml, normalizeLink } from "$lib/communication/html";

	interface Props {
		value: string;
		labelledby: string;
	}
	let { value = $bindable(), labelledby }: Props = $props();

	let editor: HTMLDivElement;

	function run(command: string, argument?: string) {
		editor.focus();
		document.execCommand(command, false, argument);
		value = editor.innerHTML;
	}

	function toggleHeading() {
		const inHeading = document.queryCommandValue("formatBlock") === "h3";
		run("formatBlock", inHeading ? "p" : "h3");
	}

	function addLink() {
		const selection = window.getSelection();
		const inEditor = selection?.rangeCount && editor.contains(selection.anchorNode);
		const range = inEditor ? selection.getRangeAt(0) : null;
		const typed = prompt("Link address");
		if (!typed) return;
		const href = normalizeLink(typed);
		if (!href) {
			alert("That isn't a web or email address.");
			return;
		}
		editor.focus();
		if (range) {
			selection?.removeAllRanges();
			selection?.addRange(range);
		}
		if (range && !range.collapsed) run("createLink", href);
		else run("insertHTML", cleanHtml(`<a href="${href}">${typed.replace(/</g, "&lt;")}</a>`));
	}

	const tools = [
		{ name: "Bold", label: "B", look: "fw-bold", action: () => run("bold") },
		{ name: "Italic", label: "I", look: "fst-italic", action: () => run("italic") },
		{
			name: "Underline",
			label: "U",
			look: "text-decoration-underline",
			action: () => run("underline")
		},
		{ name: "Heading", label: "Heading", action: toggleHeading },
		{ name: "Bulleted list", label: "Bullets", action: () => run("insertUnorderedList") },
		{ name: "Numbered list", label: "Numbers", action: () => run("insertOrderedList") },
		{ name: "Link", label: "Link", action: addLink },
		{
			name: "Clear formatting",
			label: "Clear",
			action: () => {
				run("removeFormat");
				run("unlink");
			}
		}
	];

	function paste(event: ClipboardEvent) {
		const html = event.clipboardData?.getData("text/html");
		// Plain text pastes well on its own.
		if (!html) return;
		event.preventDefault();
		run("insertHTML", cleanHtml(html));
	}
</script>

<div class="border rounded">
	<div class="d-flex flex-wrap gap-1 p-2 border-bottom" role="toolbar" aria-label="Formatting">
		{#each tools as tool (tool.name)}
			<button
				type="button"
				class="btn btn-sm btn-outline-secondary"
				title={tool.name}
				aria-label={tool.name}
				onmousedown={(event) => event.preventDefault()}
				onclick={tool.action}><span class={tool.look}>{tool.label}</span></button
			>
		{/each}
	</div>
	<div
		bind:this={editor}
		class="p-3 text-break"
		style="min-height: 20rem"
		contenteditable="true"
		role="textbox"
		tabindex="0"
		aria-multiline="true"
		aria-labelledby={labelledby}
		onfocus={() => document.execCommand("defaultParagraphSeparator", false, "p")}
		oninput={() => (value = editor.innerHTML)}
		onpaste={paste}
		ondrop={(event) => event.preventDefault()}
	></div>
</div>
