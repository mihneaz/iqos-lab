<script lang="ts">
  import type { Activity } from '../device/events';

  /** inline: no box or label, for the overview header. */
  let { activity, inline = false }: { activity: Activity; inline?: boolean } = $props();

  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  function ago(at: number): string {
    const s = Math.max(0, Math.floor((now - at) / 1000));
    if (s < 60) return `${s} s ago`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
  }

  const known = $derived(
    activity.holderConnected !== undefined ||
      activity.stickInserted !== undefined ||
      activity.usbPowered !== undefined,
  );
</script>

{#if known}
  <div
    class={inline
      ? 'flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs'
      : 'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-2 text-sm'}
    aria-live="polite"
  >
    {#if !inline}
      <span class="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Now</span>
    {/if}
    {#if activity.holderConnected !== undefined}
      <span class={activity.holderConnected ? 'text-violet-300' : 'text-zinc-400'}>
        {activity.holderConnected ? 'Holder in charger' : 'Holder out or cap open'}
      </span>
    {/if}
    {#if activity.stickInserted !== undefined}
      <span class="text-zinc-600">·</span>
      <span class={activity.stickInserted ? 'text-amber-300' : 'text-zinc-400'}>
        <span
          class="underline decoration-dotted underline-offset-2"
          title="Unverified interpretation"
        >
          {activity.stickInserted ? 'Stick in' : 'No stick'}
        </span>
      </span>
    {/if}
    {#if activity.usbPowered !== undefined}
      <span class="text-zinc-600">·</span>
      <span class={activity.usbPowered ? 'text-lime-300' : 'text-zinc-400'}>
        <span
          class="underline decoration-dotted underline-offset-2"
          title="Unverified interpretation"
        >
          {activity.usbPowered ? 'Charging (USB)' : 'On battery'}
        </span>
      </span>
    {/if}
    {#if activity.lastChangeAt !== undefined}
      <span class="text-zinc-600">·</span>
      <span class="text-zinc-500">
        last change: {activity.lastChange}, {ago(activity.lastChangeAt)}
      </span>
    {/if}
  </div>
{/if}
