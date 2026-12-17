<script lang="ts" module>
  /** Outline drawings of our own (not IQOS artwork), one per form factor. */
  export type Glyph = 'iluma' | 'prime' | 'iluma-i' | 'one' | 'duo' | 'unknown';

  /** DIS model number → drawing. Models we haven't seen fall back to 'unknown'. */
  export function glyphFor(model: string | undefined): Glyph {
    switch (model?.trim().toUpperCase()) {
      case 'M0001':
        return 'iluma';
      case 'C1502':
        return 'prime';
      case 'M0004':
        return 'one';
      case 'DUO':
      case 'IQOS 3.1':
        return 'duo';
      default:
        return 'unknown';
    }
  }
</script>

<script lang="ts">
  let {
    glyph,
    holderOut = false,
    class: cls = '',
  }: {
    glyph: Glyph;
    /** Two-piece models: draw the holder beside the charger with the lid open. */
    holderOut?: boolean;
    class?: string;
  } = $props();

  const twoPiece = $derived(glyph === 'iluma' || glyph === 'prime' || glyph === 'iluma-i');
</script>

<svg
  viewBox="0 -8 64 104"
  class={cls}
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  role="img"
  aria-label={glyph === 'one'
    ? 'One-piece device'
    : twoPiece || glyph === 'duo'
      ? holderOut
        ? 'Pocket charger, holder out'
        : 'Pocket charger with holder inside'
      : 'Unknown device'}
>
  {#if twoPiece}
    {#if holderOut}
      <!-- charger body, lid hinged open on the left -->
      <path d="M8 26 V79 Q8 90 19 90 H31 Q42 90 42 79 V26 Z" />
      <rect
        x="8"
        y="14"
        width="34"
        height="12"
        rx="6"
        transform="rotate(-30 8 26)"
        class="opacity-60"
      />
      <!-- holder beside the charger -->
      <rect x="49" y="22" width="9" height="62" rx="4.5" />
      <path d="M49 32 H58" class="opacity-60" />
    {:else}
      <!-- charger body with closed lid -->
      <rect x="8" y="14" width="34" height="76" rx="11" />
      <path d="M8 26 H42" class="opacity-60" />
    {/if}
    {#if glyph === 'prime'}
      <!-- wrap band around the middle -->
      <rect x="5" y="44" width="40" height="22" rx="4" />
    {:else if glyph === 'iluma-i'}
      <!-- small touch screen -->
      <rect x="17" y="36" width="16" height="10" rx="2" />
    {:else}
      <!-- status light -->
      <path d="M21 72 H29" />
    {/if}
  {:else if glyph === 'duo'}
    <!-- IQOS 3 DUO: rounder pocket charger, holder goes in through a side door -->
    {#if holderOut}
      <path d="M38 6 H20 Q6 6 6 22 V74 Q6 90 20 90 H38 Z" />
      <path d="M38 6 Q46 6 48 12" class="opacity-60" />
      <rect x="50" y="18" width="9" height="62" rx="4.5" />
      <path d="M50 28 H59" class="opacity-60" />
    {:else}
      <rect x="6" y="6" width="44" height="84" rx="16" />
      <path d="M38 6 V90" class="opacity-60" />
    {/if}
    <!-- button and two charge lights -->
    <circle cx="22" cy="40" r="4" />
    <path d="M18 60 H20 M24 60 H26" />
  {:else if glyph === 'one'}
    <!-- one-piece body with removable cap -->
    <rect x="18" y="4" width="28" height="88" rx="12" />
    <path d="M18 24 H46" class="opacity-60" />
    <circle cx="32" cy="14" r="3" class="opacity-60" />
    <!-- button and three status lights -->
    <circle cx="32" cy="46" r="4" />
    <path d="M27 60 H29 M31 60 H33 M35 60 H37" />
  {:else}
    <rect x="14" y="8" width="36" height="80" rx="12" stroke-dasharray="4 4" />
    <path d="M27 40 Q27 34 32 34 Q37 34 37 39 Q37 43 32 45 V50" />
    <circle cx="32" cy="57" r="0.8" fill="currentColor" />
  {/if}
</svg>
