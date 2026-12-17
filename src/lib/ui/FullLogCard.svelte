<script lang="ts">
  import Card from './Card.svelte';

  export interface FullLogRow {
    index: number;
    label: string;
    value: string;
    detail?: string;
    /** Real time (clock-corrected), or null when the entry predates the device's clock. */
    ms: number | null;
  }
  export interface FullLog {
    title: string;
    address: number;
    /** Side of the central timeline: holder left, charger right. */
    side: 'left' | 'right';
    rows: FullLogRow[];
    /** Next entry index to read. */
    next: number;
    zeros: number;
    done: boolean;
    /** Why reading ended, once `done` (or "holder not linked"). */
    stop: string;
    kinds: { boot: number; powerUp: number; flag: number; other: number };
  }

  let {
    logs,
    full,
    page,
    busy,
    canRead,
    onmore,
    onall,
    head,
  }: {
    logs: FullLog[];
    /** Every log has been read to its end. */
    full: boolean;
    page: number;
    busy: boolean;
    canRead: boolean;
    onmore: () => void;
    onall: () => void;
    head?: import('svelte').Snippet;
  } = $props();

  type Item = FullLogRow & { side: 'left' | 'right'; unit: string; key: number };
  const twoSided = $derived(logs.length > 1);
  /**
   * Each log is already newest first (its entry order), so it is kept as is. Sort key = the
   * entry's time; an undated entry (clock reset) takes the key of the entry before it in its own
   * log. The two logs are merged by key, and only down to the point every unfinished log has
   * reached: an older page of one log can't then land above entries already shown.
   */
  const merged = $derived.by(() => {
    const keyed = logs.map((l) => {
      let last = Infinity;
      return l.rows.map((r): Item => {
        if (r.ms !== null) last = r.ms;
        return { ...r, side: l.side, unit: l.title, key: last };
      });
    });
    const open = keyed.filter((rows, i) => !logs[i]!.done && rows.length);
    const horizon = open.length ? Math.max(...open.map((rows) => rows.at(-1)!.key)) : -Infinity;
    const all: Item[] = [];
    const at = keyed.map(() => 0);
    for (;;) {
      let pick = -1;
      for (let i = 0; i < keyed.length; i++) {
        const r = keyed[i]![at[i]!];
        if (r && (pick < 0 || r.key > keyed[pick]![at[pick]!]!.key)) pick = i;
      }
      if (pick < 0) break;
      all.push(keyed[pick]![at[pick]!++]!);
    }
    const shown = all.filter((r) => r.key >= horizon);
    return { shown, held: all.length - shown.length };
  });

  const clock = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  /** Recent dates in words; older ones as a date. Clock-reset entries keep the device's own time. */
  function friendly(it: Item): string {
    if (it.ms === null) return `${it.value} (device clock)`;
    const d = new Date(it.ms);
    const ago = Date.now() - it.ms;
    const min = Math.round(ago / 60_000);
    if (ago >= 0 && min < 1) return 'Just now';
    if (ago >= 0 && min < 60) return `${min} min ago`;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const day = 86_400_000;
    if (ago >= 0 && ago < 6 * 3_600_000) return `${Math.round(ago / 3_600_000)} h ago`;
    if (it.ms >= today.getTime()) return `Today, ${clock(d)}`;
    if (it.ms >= today.getTime() - day) return `Yesterday, ${clock(d)}`;
    if (it.ms >= today.getTime() - 6 * day)
      return `${d.toLocaleDateString([], { weekday: 'long' })}, ${clock(d)}`;
    return d.toLocaleString([], {
      day: 'numeric',
      month: 'short',
      ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
      hour: '2-digit',
      minute: '2-digit',
    });
  }
</script>

{#snippet when(it: Item)}
  <p class="text-xs text-zinc-400 tabular-nums" title={it.ms !== null ? it.value : undefined}>
    {friendly(it)}
  </p>
{/snippet}

{#snippet entry(it: Item, withDate: boolean)}
  {#if withDate}{@render when(it)}{/if}
  <p class={withDate ? 'text-zinc-300' : 'font-medium text-zinc-50'}>{it.label}</p>
  {#if it.detail}
    <p class="font-mono text-[11px] break-all text-zinc-500">{it.detail}</p>
  {/if}
{/snippet}

<!-- Own outline drawings (not IQOS artwork): a pocket charger with its lid line, and a holder.
     Stroke widths give ~1.25 px lines at h-7, like the device drawing at the top. -->
{#snippet icon(unit: string)}
  {#if unit === 'Charger'}
    <svg
      viewBox="5.25 1.75 13.5 20.5"
      class="h-7 w-auto shrink-0 text-zinc-300"
      fill="none"
      stroke="currentColor"
      stroke-width="0.9"
      aria-hidden="true"
    >
      <rect x="6" y="2.5" width="12" height="19" rx="3" />
      <path d="M6 8h12" />
      <circle cx="12" cy="14.5" r="1" />
    </svg>
  {:else}
    <svg
      viewBox="8.25 0.75 7.5 22.5"
      class="h-7 w-auto shrink-0 text-zinc-300"
      fill="none"
      stroke="currentColor"
      stroke-width="1"
      aria-hidden="true"
    >
      <rect x="9" y="1.5" width="6" height="21" rx="3" />
      <path d="M9 6.5h6" />
    </svg>
  {/if}
{/snippet}

<Card title="System faults" {head} badge="event log · read-only">
  {#if logs.length}
    <div class="mb-4 grid gap-x-8 gap-y-2 {twoSided ? 'md:grid-cols-2' : ''}">
      {#each logs as l (l.title)}
        <p
          class="flex items-center gap-2.5 text-base font-semibold text-zinc-100 {twoSided &&
          l.side === 'right'
            ? 'md:pl-4'
            : ''}"
        >
          {@render icon(l.title)}
          {l.title}
          {#if l.stop === 'holder not linked'}<span class="text-xs font-normal text-zinc-500">
              not linked
            </span>{/if}
        </p>
      {/each}
    </div>
  {/if}

  {#if !merged.shown.length}
    <p class="text-sm text-zinc-500">{busy ? 'Reading…' : 'Nothing read yet.'}</p>
  {:else}
    <ol class="relative pt-1 text-sm">
      <!-- the central line on desktop, the left line on mobile -->
      <span
        class="absolute top-0 bottom-0 left-1.5 w-px bg-zinc-700 {twoSided ? 'md:left-1/2' : ''}"
      ></span>
      {#each merged.shown as it (it.unit + it.index)}
        <li class="relative pb-3 last:pb-0 {twoSided ? 'md:grid md:grid-cols-2 md:gap-x-8' : ''}">
          <span
            class="absolute top-1.5 left-[1px] size-2.5 rounded-full border border-zinc-900 bg-zinc-400 {twoSided
              ? 'md:left-1/2 md:-ml-[5px]'
              : ''}"
          ></span>
          <!-- mobile / one-sided: everything right of the line, tagged with the unit -->
          <div class="pl-5 {twoSided ? 'md:hidden' : ''}">
            {#if twoSided}
              <p
                class="flex items-center gap-1 text-[10px] font-semibold tracking-wider text-zinc-500 uppercase"
              >
                {it.unit}
              </p>
            {/if}
            {@render entry(it, true)}
          </div>
          {#if twoSided}
            <!-- desktop: the event in its own column, its date across the dot -->
            <div class="hidden md:block md:pr-4 {it.side === 'right' ? 'text-right' : ''}">
              {#if it.side === 'left'}{@render entry(it, false)}{:else}{@render when(it)}{/if}
            </div>
            <div class="hidden md:block md:pl-4">
              {#if it.side === 'right'}{@render entry(it, false)}{:else}{@render when(it)}{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}

  <div class="mt-4 flex flex-wrap items-center gap-3">
    {#if !full}
      <button
        class="rounded-lg bg-zinc-800 px-3 py-1.5 text-sm font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-40"
        disabled={!canRead || busy}
        onclick={onmore}
      >
        {busy ? 'Reading…' : `Load ${page} more`}
      </button>
      <button
        class="rounded-lg px-3 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
        disabled={!canRead || busy}
        onclick={onall}
      >
        Read all
      </button>
      <span class="text-xs text-zinc-500">
        One read per entry: about 1.5 s each over Bluetooth, a few ms over USB.
      </span>
    {:else}
      <span class="text-xs text-zinc-500">Both logs read to the end.</span>
    {/if}
  </div>
</Card>
