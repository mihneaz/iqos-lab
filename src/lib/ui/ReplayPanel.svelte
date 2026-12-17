<script lang="ts">
  import type { Fixture } from '../fixtures';

  let {
    fixtures,
    selected = $bindable(),
    speed = $bindable(),
    playing,
    onplay,
    onstop,
  }: {
    fixtures: Fixture[];
    selected: string;
    speed: number;
    playing: boolean;
    onplay: () => void;
    onstop: () => void;
  } = $props();
</script>

<section
  class="flex flex-wrap items-end gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4"
>
  <label class="flex min-w-48 flex-1 flex-col gap-1 text-xs text-zinc-400">
    Replay capture
    <select
      bind:value={selected}
      disabled={playing}
      class="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
    >
      {#each fixtures as f (f.id)}
        <option value={f.id}>{f.label}</option>
      {/each}
    </select>
  </label>
  <label class="flex flex-col gap-1 text-xs text-zinc-400">
    Speed
    <select
      bind:value={speed}
      disabled={playing}
      class="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
    >
      {#each [1, 2, 5, 10] as s (s)}<option value={s}>{s}×</option>{/each}
    </select>
  </label>
  {#if playing}
    <button class="btn btn-primary" onclick={onstop}>Stop</button>
  {:else}
    <button class="btn btn-primary" onclick={onplay}>Play replay</button>
  {/if}
</section>
