<script lang="ts">
  import Card from './Card.svelte';
  import type { SnapshotRow } from '../history/rows';
  import { fmtWhen } from './when';

  let {
    rows,
    now,
    current,
    puffsNote,
    newTab = false,
  }: {
    /** Newest first. */
    rows: SnapshotRow[];
    now: number;
    /** The snapshot on screen (snapshot view), highlighted. */
    current?: string;
    /** Shown when the puffs field is unconfirmed for this model. */
    puffsNote?: string;
    /** Open snapshot links in a new tab (live view: keeps the connection). */
    newTab?: boolean;
  } = $props();

  const SHOWN = 10;
  let showAll = $state(false);
  const shown = $derived(showAll ? rows : rows.slice(0, SHOWN));
  const hasPuffs = $derived(rows.some((r) => r.puffs !== undefined));
  const href = (at: string) => `?replay&demo&snapshot=${encodeURIComponent(at)}`;
  const fmtMin = (s: number) => `${Math.round(s / 60)} min`;
</script>

<Card title="History" badge={`${rows.length} snapshot${rows.length === 1 ? '' : 's'}`}>
  <table class="w-full text-sm">
    <thead class="text-left text-xs text-zinc-500">
      <tr>
        <th class="pb-1 font-normal">When</th>
        <th class="pb-1 text-right font-normal">Sticks</th>
        {#if hasPuffs}<th class="pb-1 text-right font-normal">Puffs</th>{/if}
        <th class="pb-1 text-right font-normal">Heating</th>
      </tr>
    </thead>
    <tbody>
      {#each shown as r (r.at)}
        <tr class="border-t border-zinc-800 {r.at === current ? 'bg-zinc-800/60' : ''}">
          <td class="py-1.5">
            <a
              href={href(r.at)}
              target={newTab ? '_blank' : undefined}
              class="text-zinc-200 underline decoration-zinc-600 underline-offset-4 hover:text-white"
            >
              {fmtWhen(r.at, now)}
            </a>
            <span class="text-xs text-zinc-500">
              · {r.transport === 'usb' ? 'USB' : 'Bluetooth'}
            </span>
          </td>
          <td class="py-1.5 text-right tabular-nums">
            {#if r.sticks === undefined}<span class="text-zinc-500">–</span>{:else}
              {r.sticks.toLocaleString()}
              {#if r.delta}<span class="text-xs text-emerald-400">+{r.delta.sticks}</span>{/if}
            {/if}
          </td>
          {#if hasPuffs}
            <td class="py-1.5 text-right tabular-nums">
              {#if r.puffs === undefined}<span class="text-zinc-500">–</span>{:else}
                {r.puffs.toLocaleString()}
                {#if r.delta?.puffs !== undefined}
                  <span class="text-xs text-emerald-400">+{r.delta.puffs}</span>
                {/if}
              {/if}
            </td>
          {/if}
          <td class="py-1.5 text-right text-zinc-400 tabular-nums">
            {r.delta ? `+${fmtMin(r.delta.usageSeconds)}` : '–'}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#if rows.length > SHOWN && !showAll}
    <button
      class="mt-2 w-full rounded-lg py-1.5 text-xs text-zinc-400 hover:bg-zinc-800/60"
      onclick={() => (showAll = true)}
    >
      Show all {rows.length}
    </button>
  {/if}
  {#if puffsNote}<p class="mt-2 text-xs text-zinc-500">{puffsNote}</p>{/if}
</Card>
