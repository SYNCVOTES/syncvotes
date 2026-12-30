<script lang="ts">
	import { store } from '$lib/wallet-store.svelte';
	import UnlockForm from './unlock-form.svelte';
	import Problem from './problem.svelte';

	/**
	 * On a page a visitor may read, while a key on this device is locked: the page shows what
	 * anyone sees, and unlocking here shows it as the party's own without leaving it. `problem`
	 * is off where the page already says what went wrong.
	 */
	let { problem = true, class: className = '' }: { problem?: boolean; class?: string } = $props();
</script>

{#if store.screen.at === 'locked'}
	<div class="mb-6 space-y-3 border border-border bg-surface px-4 py-3 {className}">
		<div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
			<p class="text-body-sm text-ink-mid">
				Your wallet is locked, so you see this page as a visitor. Unlock it to act.
			</p>
			<div class="w-full max-w-sm"><UnlockForm /></div>
		</div>
		{#if problem}<Problem message={store.problem} />{/if}
	</div>
{/if}
