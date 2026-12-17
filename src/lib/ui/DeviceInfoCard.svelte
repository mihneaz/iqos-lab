<script lang="ts">
  import Card from './Card.svelte';

  export type InfoStatus = 'ok' | 'unsupported' | 'error' | 'pending';

  export interface InfoRow {
    id: string;
    label: string;
    value: string;
    /** Secondary line, e.g. raw bytes or a caveat. */
    detail?: string;
    status: InfoStatus;
  }

  export interface InfoSection {
    title: string;
    rows: InfoRow[];
    /** Draw the rows as a vertical timeline (event log, newest first). */
    timeline?: boolean;
    note?: string;
  }

  let {
    busy,
    sections,
    commandCount,
    at,
    head,
  }: {
    busy: boolean;
    sections: InfoSection[];
    commandCount: number;
    at: string | null;
    head?: import('svelte').Snippet;
  } = $props();

  // The event log timeline goes first when there is one.
  const ordered = $derived(
    [...sections].sort((a, b) => Number(!!b.timeline) - Number(!!a.timeline)),
  );

  // Only identifiers are worth copying.
  const COPYABLE = new Set(['S1', 'S2', 'R3', 'R4', 'R5', 'R6']);

  let copiedId: string | null = $state(null);
  async function copyRow(row: InfoRow) {
    await navigator.clipboard.writeText(row.value);
    copiedId = row.id;
    setTimeout(() => (copiedId = copiedId === row.id ? null : copiedId), 1200);
  }

  const tone: Record<InfoStatus, string> = {
    ok: 'text-zinc-50',
    unsupported: 'text-zinc-500',
    error: 'text-red-400',
    pending: 'text-zinc-500',
  };
</script>

<Card title="Metadata" {head} badge={at ? `read-only · read ${at}` : 'read-only'}>
  {#if busy}<p class="mb-2 text-xs text-zinc-500">Reading…</p>{/if}
  {#if !sections.length && !busy}
    <p class="text-sm text-zinc-500">
      Use Refresh at the top to read ({commandCount} read commands).
    </p>
  {/if}

  {#if sections.length}
    <div class="space-y-5">
      {#each ordered as section (section.title)}
        <details open class="group">
          <summary
            class="mb-1 flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-semibold tracking-wider text-zinc-400 uppercase select-none hover:text-zinc-200 [&::-webkit-details-marker]:hidden"
          >
            <svg
              viewBox="0 0 12 12"
              class="size-3 shrink-0 -rotate-90 transition-transform group-open:rotate-0"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              aria-hidden="true"
            >
              <path d="M3 4.5 6 7.5 9 4.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>{section.title}</span>
          </summary>
          <!-- content indented by the chevron's width + gap (12 + 6 px) so it lines up with the title -->
          <div class="pl-[18px]">
            {#if section.timeline}
              <ol class="relative ml-1.5 border-l border-zinc-700 text-sm">
                {#each section.rows as row (row.id)}
                  <li class="relative pb-3 pl-4 last:pb-0">
                    <span
                      class="absolute top-1.5 -left-[5px] size-2.5 rounded-full border border-zinc-900
                      {row.status === 'ok' ? 'bg-emerald-400' : 'bg-zinc-600'}"
                    ></span>
                    <p class="{tone[row.status]} font-medium">
                      {row.label}
                      <span class="text-[10px] font-normal text-zinc-600">{row.id}</span>
                    </p>
                    <p class="text-zinc-300">{row.value}</p>
                    {#if row.detail}
                      <p class="font-mono text-[11px] break-all text-zinc-500">{row.detail}</p>
                    {/if}
                  </li>
                {/each}
              </ol>
              {#if section.note}<p class="mt-2 text-[11px] text-zinc-600">{section.note}</p>{/if}
            {:else}
              <dl class="divide-y divide-zinc-800/70 text-sm">
                {#each section.rows as row (row.id)}
                  <div class="grid grid-cols-[8.5rem_1fr] gap-x-3 py-1.5 sm:grid-cols-[13rem_1fr]">
                    <dt class="flex items-baseline justify-between gap-2 text-zinc-500">
                      <span>{row.label}</span>
                      <span class="font-mono text-[10px] text-zinc-600">{row.id}</span>
                    </dt>
                    <dd class="min-w-0 break-words {tone[row.status]}">
                      {row.value}
                      {#if row.status === 'ok' && COPYABLE.has(row.id)}
                        <button
                          class="ml-1 rounded px-1 text-[10px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                          title="Copy {row.label}"
                          onclick={() => copyRow(row)}
                        >
                          {copiedId === row.id ? 'copied' : 'copy'}
                        </button>
                      {/if}
                      {#if row.detail}
                        <span class="block font-mono text-[11px] break-all text-zinc-500">
                          {row.detail}
                        </span>
                      {/if}
                    </dd>
                  </div>
                {/each}
              </dl>
            {/if}
          </div>
        </details>
      {/each}
    </div>
  {/if}
</Card>
