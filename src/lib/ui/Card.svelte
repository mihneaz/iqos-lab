<script lang="ts">
  import type { Snippet } from 'svelte';
  let {
    title,
    head,
    badge,
    children,
  }: {
    title: string;
    /** Replaces the title text, e.g. with a view toggle. */
    head?: Snippet;
    badge?: string;
    children: Snippet;
  } = $props();
</script>

<section class="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
  <header class="mb-3 flex flex-wrap items-center justify-between gap-3">
    {#if head}{@render head()}{:else}
      <h2 class="text-xs font-semibold tracking-wider text-zinc-400 uppercase">{title}</h2>
    {/if}
    {#if badge}<span class="text-[10px] text-zinc-500">{badge}</span>{/if}
  </header>
  {@render children()}
</section>
