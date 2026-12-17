<script lang="ts">
  import { summarize } from '../device/decode';
  import type { EventKind, LogEvent } from '../device/events';
  import { toHex } from '../protocol/hex';
  import { shortUuid } from '../protocol/uuids';
  import type { LogEntry } from '../transport/types';
  import Card from './Card.svelte';

  let {
    entries,
    events = [],
    label = 'log',
    onclear,
    head,
  }: {
    entries: LogEntry[];
    /** Parallel to entries (device/events.ts). */
    events?: (LogEvent | null)[];
    label?: string;
    onclear?: () => void;
    head?: import('svelte').Snippet;
  } = $props();
  let filter = $state('');
  let eventsOnly = $state(false);
  // Only rows that arrive while the log is open flash; not the backlog on (re)opening.
  // svelte-ignore state_referenced_locally
  const firstNew = entries.length;

  // Newest first, so fresh entries are visible without scrolling.
  const rows = $derived(
    entries
      .map((e, i) => ({
        e,
        i,
        ev: events[i] ?? null,
        time: (e.t / 1000).toFixed(3),
        char: e.uuid ? shortUuid(e.uuid) : '',
        hex: e.bytes ? toHex(e.bytes) : '',
        summary: e.message ?? summarize(e.uuid, e.bytes),
      }))
      .reverse(),
  );
  const shown = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    const base = eventsOnly ? rows.filter((r) => r.ev) : rows;
    if (!q) return base;
    return base.filter((r) =>
      [r.e.dir, r.e.op, r.char, r.hex, r.summary, r.ev?.text ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  });

  /** Same shape as tools/ble_survey.py captures (notifications), plus the full log. */
  function exportJson() {
    const when = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const data = {
      when,
      label,
      source: 'iqos-lab raw log',
      devices: [
        {
          address: null,
          name: null,
          services: [],
          notifications: entries
            .filter((e) => e.op === 'notify' && e.uuid && e.bytes)
            .map((e) => ({ t: e.t / 1000, uuid: e.uuid, hex: toHex(e.bytes!) })),
        },
      ],
      log: entries.map((e, i) => ({
        t: e.t / 1000,
        at: e.at,
        dir: e.dir,
        op: e.op,
        uuid: e.uuid ?? null,
        hex: e.bytes ? toHex(e.bytes) : null,
        message: e.message ?? null,
        event: events[i]?.text ?? null,
      })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rawlog-${when}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const dirClass: Record<LogEntry['dir'], string> = {
    rx: 'text-emerald-400',
    tx: 'text-amber-400',
    '--': 'text-zinc-500',
  };

  const evClass: Record<EventKind, string> = {
    connection: 'text-sky-300',
    holder: 'text-violet-300',
    battery: 'text-emerald-300',
    stick: 'text-amber-300',
    power: 'text-lime-300',
    telemetry: 'text-zinc-500',
    command: 'text-amber-200',
    reply: 'text-zinc-300',
    error: 'text-red-400',
  };
</script>

{#snippet header()}
  <div class="flex w-full flex-wrap items-center gap-2">
    {@render head?.()}
    <input
      bind:value={filter}
      placeholder="Filter (e.g. f8a5, notify, 5B)"
      aria-label="Filter the log"
      class="h-8 min-w-40 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-500 focus:outline-none"
    />
    <div class="flex gap-2">
      <button
        class="ctl {eventsOnly
          ? 'border-emerald-600 bg-emerald-600/20 text-emerald-200 hover:bg-emerald-600/30'
          : ''}"
        aria-pressed={eventsOnly}
        onclick={() => (eventsOnly = !eventsOnly)}
      >
        Known events
      </button>
      <button class="ctl" onclick={exportJson} disabled={!entries.length}>Export</button>
      {#if onclear}
        <button class="ctl" onclick={onclear} disabled={!entries.length}>Clear</button>
      {/if}
    </div>
  </div>
{/snippet}

<Card title="Raw event log" head={header}>
  <div class="max-h-96 overflow-auto overscroll-contain rounded-lg bg-zinc-950 font-mono text-xs">
    {#if shown.length === 0}
      <p class="p-3 text-zinc-600">
        {entries.length ? 'No matching entries.' : 'Nothing logged yet.'}
      </p>
    {:else}
      <table class="w-max min-w-full border-collapse">
        <tbody>
          {#each shown as r (r.i)}
            <tr class="{r.i >= firstNew ? 'log-new' : ''} border-b border-zinc-900 align-top">
              <td class="py-1 pr-2 pl-2 text-zinc-600 tabular-nums">{r.time}</td>
              <td
                class="py-1 pr-2 font-sans whitespace-nowrap {r.ev ? evClass[r.ev.kind] : ''}"
                title={r.ev
                  ? [r.ev.detail, r.ev.unverified ? 'Unverified interpretation' : '']
                      .filter(Boolean)
                      .join(' · ')
                  : undefined}
              >
                {#if r.ev}<span
                    class={r.ev.unverified
                      ? 'underline decoration-dotted decoration-from-font underline-offset-2'
                      : ''}
                  >
                    {r.ev.text}
                  </span>{/if}
              </td>
              <td class="py-1 pr-2 {dirClass[r.e.dir]}">{r.e.dir.toUpperCase()}</td>
              <td class="hidden py-1 pr-2 text-zinc-500 sm:table-cell">{r.e.op}</td>
              <td class="hidden py-1 pr-2 text-sky-400 sm:table-cell">{r.char}</td>
              <td class="py-1 pr-2 whitespace-nowrap text-zinc-200">{r.hex}</td>
              <td class="hidden py-1 pr-2 whitespace-nowrap text-zinc-400 md:table-cell">
                {r.summary}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</Card>

<style>
  /* Rows are keyed by entry index, so only newly added rows mount and animate. */
  .log-new {
    animation: log-fade 1.6s ease-out;
  }
  @keyframes log-fade {
    from {
      background-color: rgb(16 185 129 / 0.25);
    }
    to {
      background-color: transparent;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .log-new {
      animation: none;
    }
  }
</style>
