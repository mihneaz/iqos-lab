<script lang="ts">
  import type { BatteryPoint } from '../device/events';
  import type { BatteryReading } from '../protocol/gatt';
  import { toHex } from '../protocol/hex';
  import Card from './Card.svelte';
  let {
    battery,
    history = [],
    noHolder = false,
  }: { battery?: BatteryReading; history?: BatteryPoint[]; noHolder?: boolean } = $props();

  const W = 200;
  const H = 36;
  // Sparkline over this session's readings, x by wall-clock time, y 0–100 %.
  const spark = $derived.by(() => {
    if (history.length < 2) return null;
    const t0 = history[0]!.at;
    const span = Math.max(1, history.at(-1)!.at - t0);
    const x = (at: number) => ((at - t0) / span) * W;
    const y = (pct: number) => H - (Math.min(100, Math.max(0, pct)) / 100) * H;
    // SVG path; a null value (e.g. holder out) breaks the line instead of bridging it.
    const line = (pick: (p: BatteryPoint) => number | null) => {
      let d = '';
      let pen = 'M';
      for (const p of history) {
        const v = pick(p);
        if (v === null) {
          pen = 'M';
          continue;
        }
        d += `${pen}${x(p.at).toFixed(1)},${y(v).toFixed(1)} `;
        pen = 'L';
      }
      return d.trim();
    };
    const mins = Math.round(span / 60_000);
    return {
      charger: line((p) => p.charger),
      holder: line((p) => p.holder),
      label: `${history.length} readings · ${mins < 1 ? '<1' : mins} min`,
    };
  });
</script>

{#snippet meter(label: string, pct: number)}
  <div>
    <div class="flex items-baseline justify-between">
      <span class="text-sm text-zinc-400">{label}</span>
      <span class="text-2xl font-semibold text-zinc-50 tabular-nums">{pct}%</span>
    </div>
    <div class="mt-1 h-2 overflow-hidden rounded-full bg-zinc-800">
      <div
        class="h-full rounded-full bg-emerald-500 transition-all"
        style:width="{Math.min(100, pct)}%"
      ></div>
    </div>
  </div>
{/snippet}

<Card title="Battery" badge={battery?.source ?? 'f8a54120'}>
  {#if battery}
    <div class="space-y-3">
      {@render meter('Charger / device', battery.chargerPercent)}
      {#if battery.holderPercent !== null}
        {@render meter('Holder', battery.holderPercent)}
      {:else if !battery.onePiece && !noHolder}
        <p class="text-xs text-zinc-500">
          {battery.holderConnected
            ? 'Holder connected, no level yet'
            : 'Holder not connected (cap open or holder out)'}
        </p>
      {/if}
      <div class="space-y-0.5 text-xs text-zinc-500 opacity-70">
        {#if battery.hypothesis.temperatureC !== null}
          <p>🔬 temperature? {battery.hypothesis.temperatureC} °C</p>
        {/if}
        {#if battery.hypothesis.voltageMv !== null}
          <p>🔬 voltage? {(battery.hypothesis.voltageMv / 1000).toFixed(3)} V</p>
        {/if}
      </div>
      {#if spark}
        <div>
          <svg
            viewBox="0 0 {W} {H}"
            preserveAspectRatio="none"
            class="h-9 w-full overflow-visible"
            role="img"
            aria-label="Battery level this session"
          >
            <path
              d={spark.charger}
              fill="none"
              stroke="rgb(16 185 129)"
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
            {#if spark.holder}
              <path
                d={spark.holder}
                fill="none"
                stroke="rgb(196 181 253)"
                stroke-width="1.5"
                vector-effect="non-scaling-stroke"
              />
            {/if}
          </svg>
          <p class="mt-0.5 text-[10px] text-zinc-600">
            This session: {spark.label}{spark.holder ? ' · green charger, violet holder' : ''}
          </p>
        </div>
      {/if}
      {#if battery.raw.length}
        <p class="font-mono text-xs text-zinc-600">{toHex(battery.raw)}</p>
      {/if}
    </div>
  {:else}
    <p class="text-sm text-zinc-500">No reading yet.</p>
  {/if}
</Card>
