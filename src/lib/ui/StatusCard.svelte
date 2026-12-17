<script lang="ts">
  import { stickInserted, usbPowered, type StatusReading } from '../protocol/gatt';
  import { toHex } from '../protocol/hex';
  import Card from './Card.svelte';
  let {
    status,
    unknown15c3,
    modelNumber,
  }: { status?: StatusReading; unknown15c3?: Uint8Array; modelNumber?: string } = $props();
  const stick = $derived(status ? stickInserted(modelNumber, status) : null);
  const usb = $derived(status ? usbPowered(modelNumber, status) : null);
</script>

<Card title="Status" badge="ecdfa4c0 · meaning unknown">
  {#if status}
    <p class="font-mono text-sm break-all text-zinc-100">{toHex(status.raw)}</p>
    <p class="mt-1 text-xs text-zinc-500">{status.length} bytes</p>
    {#if stick !== null}
      <p class="mt-2 text-sm text-zinc-200">
        Stick inserted: <strong>{stick ? 'yes' : 'no'}</strong>
        <span class="text-xs text-zinc-500">🔬 byte 3 bit 3 · ILUMA ONE, observed</span>
      </p>
    {/if}
    {#if usb !== null}
      <p class="mt-2 text-sm text-zinc-200">
        USB power: <strong>{usb ? 'yes, charging' : 'no'}</strong>
        <span class="text-xs text-zinc-500">
          🔬 byte 3 bit 0 · observed on ILUMA charger and ONE
        </span>
      </p>
    {/if}
    <div class="mt-3">
      <p class="mb-1 text-xs text-zinc-500">byte 0 bits (7 … 0)</p>
      <div class="flex gap-1">
        {#each [...status.byte0Bits].reverse() as on, i (i)}
          <div
            class="flex h-8 w-8 flex-col items-center justify-center rounded-md font-mono text-xs {on
              ? 'bg-sky-500/80 text-white'
              : 'bg-zinc-800 text-zinc-500'}"
          >
            <span>{on ? 1 : 0}</span>
            <span class="text-[9px] opacity-70">{7 - i}</span>
          </div>
        {/each}
      </div>
    </div>
  {:else}
    <p class="text-sm text-zinc-500">No reading yet.</p>
  {/if}
  {#if unknown15c3}
    <p class="mt-3 text-xs text-zinc-500">
      15c32c40 (undocumented): <span class="font-mono text-zinc-300">{toHex(unknown15c3)}</span>
    </p>
  {/if}
</Card>
