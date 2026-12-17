<script lang="ts" module>
  export interface MenuGroup {
    label: string;
    items: { href: string; label: string }[];
  }
</script>

<script lang="ts">
  let {
    groups,
    value = '',
    placeholder,
    older,
    newer,
    newTab = false,
    tone,
  }: {
    groups: MenuGroup[];
    /** Selected href; '' shows the placeholder. */
    value?: string;
    placeholder?: string;
    /** Same-device neighbours for the ‹ › arrows (snapshot view). */
    older?: string;
    newer?: string;
    /** Live view: open in a new tab so the connection stays up. */
    newTab?: boolean;
    tone: 'amber' | 'live';
  } = $props();

  function go(href: string) {
    if (newTab) window.open(href, '_blank');
    else location.href = href;
  }
  function onchange(e: Event) {
    const sel = e.currentTarget as HTMLSelectElement;
    if (sel.value) go(sel.value);
    if (newTab) sel.value = value;
  }
  const field = $derived(
    tone === 'amber' ? 'bg-amber-950/15 text-amber-950' : 'bg-white/20 text-white',
  );
  const arrow = $derived(
    tone === 'amber'
      ? 'text-amber-950 hover:bg-amber-950/15 disabled:opacity-30'
      : 'text-white hover:bg-white/20 disabled:opacity-30',
  );
</script>

<span class="inline-flex items-center gap-1">
  {#if older !== undefined || newer !== undefined}
    <button
      class="rounded px-1.5 {arrow}"
      disabled={!older}
      onclick={() => older && go(older)}
      aria-label="Older snapshot of this device"
      title="Older snapshot of this device"
    >
      ‹
    </button>
  {/if}
  <select
    class="max-w-[22rem] rounded px-1 py-0.5 text-xs font-medium {field}"
    {value}
    {onchange}
    aria-label="Snapshots"
  >
    {#if placeholder}<option value="" class="text-zinc-900">{placeholder}</option>{/if}
    {#each groups as g (g.label)}
      <optgroup label={g.label} class="text-zinc-900">
        {#each g.items as it (it.href)}
          <option value={it.href} class="text-zinc-900">{it.label}</option>
        {/each}
      </optgroup>
    {/each}
  </select>
  {#if older !== undefined || newer !== undefined}
    <button
      class="rounded px-1.5 {arrow}"
      disabled={!newer}
      onclick={() => newer && go(newer)}
      aria-label="Newer snapshot of this device"
      title="Newer snapshot of this device"
    >
      ›
    </button>
  {/if}
</span>
