<script lang="ts">
  import type { Snippet } from 'svelte';
  import DeviceGlyph, { glyphFor } from './DeviceGlyph.svelte';
  import type { BatteryReading } from '../protocol/gatt';
  import { PACK_PRICES, loadCountry, money, saveCountry } from '../device/prices';

  export interface Overview {
    sticks?: number;
    puffs?: number;
    /** Real (drift-corrected) time of the last stick, ms. */
    lastStickMs?: number;
    /** Average session length per stick, s (approximate counter unit). */
    avgSessionS?: number;
  }

  let {
    name,
    tested,
    battery,
    overview,
    now,
    canRead,
    busy,
    onrefresh,
    holderOut = false,
    status,
    model,
  }: {
    name?: string;
    /** null = no model known yet. */
    tested: boolean | null;
    battery?: BatteryReading;
    overview: Overview;
    now: number;
    canRead: boolean;
    busy: boolean;
    onrefresh: () => void;
    /** Charger without its holder: counters live on the holder and can't be read. */
    holderOut?: boolean;
    /** Live status line (holder, USB, last change). */
    status?: Snippet;
    /** DIS model number, for the outline drawing. */
    model?: string;
  } = $props();

  const ago = (ms: number) => {
    const min = Math.round(ms / 60000);
    if (min < 1) return 'just now';
    if (min < 90) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  };
  const mmss = (sec: number) => {
    const t = Math.round(sec);
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  const num = (n?: number) => (n === undefined ? '–' : n.toLocaleString());

  // Lifetime spend: sticks / 20 per pack × that country's pack price (guessed or picked).
  let country = $state(loadCountry());
  const price = $derived(country ? PACK_PRICES[country] : undefined);
  const spent = $derived(
    price && overview.sticks !== undefined ? (overview.sticks / 20) * price.pack : undefined,
  );
  const countries = Object.entries(PACK_PRICES).sort((a, b) =>
    a[1].country.localeCompare(b[1].country),
  );
  function pick(code: string) {
    country = code;
    saveCountry(code);
  }
</script>

{#snippet stat(label: string, value: string, sub?: string)}
  <div class="min-w-0">
    <p class="text-[11px] tracking-wide text-zinc-500 uppercase">{label}</p>
    <p class="truncate text-2xl font-semibold text-zinc-50 tabular-nums">{value}</p>
    {#if sub}<p class="truncate text-xs text-zinc-500" title={sub}>{sub}</p>{/if}
  </div>
{/snippet}

<!-- Page title: the connected device. -->
<header class="flex items-center gap-3">
  {#if model !== undefined}
    <DeviceGlyph glyph={glyphFor(model)} {holderOut} class="h-16 w-11 shrink-0 text-zinc-300" />
  {/if}
  <div class="min-w-0 flex-1">
    <h1 class="truncate text-xl font-semibold">{name ?? 'No device'}</h1>
    <div class="flex flex-wrap items-center gap-x-1.5 text-xs">
      {#if tested !== null}
        <span class={tested ? 'text-emerald-400' : 'text-amber-400'}>
          {tested ? 'Tested model' : 'Untested model, reads ask first'}
        </span>
        {#if status}<span class="text-zinc-600">·</span>{/if}
      {/if}
      {@render status?.()}
    </div>
  </div>
  {#if canRead}
    <button class="btn shrink-0" disabled={busy} onclick={onrefresh}>
      {busy ? 'Reading…' : 'Refresh'}
    </button>
  {/if}
</header>

<section
  class="rounded-2xl border border-zinc-800 bg-gradient-to-b from-zinc-900 to-zinc-900/40 p-4"
>
  <div class="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
    {@render stat(
      'Battery',
      battery ? `${battery.chargerPercent}%` : '–',
      battery
        ? battery.holderPercent !== null
          ? `holder ${battery.holderPercent}%`
          : 'holder not connected'
        : undefined,
    )}
    {@render stat(
      'Temp',
      battery?.hypothesis.temperatureC != null ? `${battery.hypothesis.temperatureC} °C` : '–',
      battery?.hypothesis.voltageMv != null
        ? `battery ${(battery.hypothesis.voltageMv / 1000).toFixed(2)} V (unverified)`
        : undefined,
    )}
    {@render stat(
      'Sticks',
      num(overview.sticks),
      holderOut && overview.sticks === undefined
        ? 'close lid with holder in'
        : overview.avgSessionS !== undefined
          ? `lifetime · ~${mmss(overview.avgSessionS)} min each`
          : 'lifetime',
    )}
    {@render stat(
      'Puffs',
      num(overview.puffs),
      overview.puffs !== undefined && overview.sticks
        ? `${(overview.puffs / overview.sticks).toFixed(1)} per stick`
        : 'lifetime',
    )}
    <div class="min-w-0">
      <p class="text-[11px] tracking-wide text-zinc-500 uppercase">Spent</p>
      <p class="truncate text-2xl font-semibold text-zinc-50 tabular-nums">
        {spent !== undefined && price ? money(spent, price.currency) : '–'}
      </p>
      <!-- Native select over the sub-line: opens the system country picker on tap. -->
      <label class="relative block max-w-full text-xs text-zinc-500">
        <span class="block truncate underline decoration-dotted underline-offset-2">
          {price ? `${money(price.pack, price.currency)}/pack · ${price.country}` : 'pick country'}
        </span>
        <select
          class="absolute inset-0 cursor-pointer opacity-0"
          aria-label="Country for the pack price"
          value={country ?? ''}
          onchange={(e) => pick(e.currentTarget.value)}
        >
          {#if !country}<option value="" disabled>Pick a country</option>{/if}
          {#each countries as [code, p] (code)}
            <option value={code}>{p.country} · {money(p.pack, p.currency)}</option>
          {/each}
        </select>
      </label>
    </div>
    {@render stat(
      'Last stick',
      overview.lastStickMs !== undefined ? ago(now - overview.lastStickMs) : '–',
      overview.lastStickMs !== undefined
        ? new Date(overview.lastStickMs).toLocaleString([], {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })
        : undefined,
    )}
  </div>
</section>
