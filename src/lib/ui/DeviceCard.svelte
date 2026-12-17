<script lang="ts">
  import type { IqosState } from '../device/iqos';
  import Card from './Card.svelte';
  let { state, source }: { state: IqosState; source?: string } = $props();
  const rows = $derived([
    ['Model', state.model ? `${state.model.name}` : '—'],
    ['Model number', state.info?.modelNumber ?? '—'],
    ['Firmware', state.info?.softwareRevision ?? '—'],
    ['Manufacturer', state.info?.manufacturerName ?? '—'],
    [
      source?.startsWith('USB') ? 'USB product name' : 'Advertised name',
      state.descriptor ? (state.descriptor.name ?? '(none)') : '—',
    ],
  ]);
</script>

<Card title="Device" badge={source ?? 'DIS 0x180A'}>
  <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
    {#each rows as [k, v] (k)}
      <dt class="text-zinc-500">{k}</dt>
      <dd class="break-words text-zinc-100">{v}</dd>
    {/each}
  </dl>
</Card>
