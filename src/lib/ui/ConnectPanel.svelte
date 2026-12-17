<script lang="ts">
  import { uploadsEnabled } from '../history/ingest';
  export type LiveStatus = 'idle' | 'connecting' | 'connected' | 'disconnected';

  let {
    available,
    status,
    hasDevice,
    error,
    onconnect,
    ondisconnect,
    onforget,
    rememberedName = null,
    onremembered,
    usbAvailable = false,
    onusb,
    remember = $bindable(true),
    snapshots = [],
  }: {
    available: boolean;
    status: LiveStatus;
    hasDevice: boolean;
    error: string | null;
    onconnect: () => void;
    ondisconnect: () => void;
    onforget: () => void;
    /** A device this browser was already granted (getDevices), offered on page load. */
    rememberedName?: string | null;
    onremembered?: () => void;
    /** WebHID present (Chrome/Edge desktop): offer a USB connection. */
    usbAvailable?: boolean;
    onusb?: () => void;
    /** Keep a snapshot of each reading in this browser (and upload it, if the build has an endpoint). */
    remember?: boolean;
    /** Stored snapshots, newest first; each link opens the snapshot view. */
    snapshots?: { href: string; title: string; when: string; detail: string }[];
  } = $props();
  const SHOWN = 8;
  let showAll = $state(false);
  const BLUEFY_URL = 'https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055';
</script>

<section class="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
  <!-- Both connect buttons are always shown; these notes say why one is disabled. -->
  {#if !available}
    <div class="rounded-xl border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-200">
      <p class="font-medium">Bluetooth isn't available in this browser.</p>
      <p class="mt-1 text-amber-200/80">
        Use Chrome (or Edge) on a computer, or
        <a
          href={BLUEFY_URL}
          target="_blank"
          rel="noopener"
          class="font-semibold underline underline-offset-2"
        >
          Bluefy
        </a> on iPhone/iPad. Safari and Firefox don't support it.
      </p>
    </div>
  {/if}
  {#if !usbAvailable}
    <div class="rounded-xl border border-amber-800 bg-amber-950/40 p-3 text-sm text-amber-200">
      <p class="font-medium">USB isn't available in this browser.</p>
      <p class="mt-1 text-amber-200/80">
        USB needs Chrome (or Edge) on a computer. Phones and tablets can't connect over USB.
      </p>
    </div>
  {/if}
  <div class="text-sm text-zinc-400">
    <p class="mb-1 font-medium text-zinc-200">Before you connect</p>
    <ul class="list-disc space-y-0.5 pl-5">
      <li>
        Wake the device with a <strong>short press</strong> on the button. It is only discoverable
        for a short while after that. An <strong>IQOS 3 DUO</strong> wakes when you take the holder out
        or put it back in.
      </li>
      <li>
        On <strong>
          iPhone (<a
            href={BLUEFY_URL}
            target="_blank"
            rel="noopener"
            class="underline underline-offset-2"
          >
            Bluefy
          </a>)
        </strong>
        the device only shows up in the list while it is in
        <strong>pairing mode</strong>.
      </li>
      <li>
        On macOS the system may ask to <strong>pair</strong> on the first connection. That prompt comes
        from the OS, not this page.
      </li>
      {#if usbAvailable}
        <li>
          <strong>USB</strong> (Chrome on a computer): plug the device in with a data cable and use
          <em>Connect via USB</em>. No pairing needed, and it is the only way in for models without
          Bluetooth.
        </li>
      {/if}
      <li>
        Read-only: this page only sends read commands, and reads device info right after connecting.
        "Tested" only marks the models we have checked it on.
      </li>
    </ul>
  </div>

  <label class="flex items-start gap-2 text-sm text-zinc-300">
    <input type="checkbox" class="mt-[3px]" bind:checked={remember} />
    <span>
      Remember device
      <span class="mt-0.5 block text-xs text-zinc-500">
        {uploadsEnabled
          ? 'Snapshots saved in localStorage and on server'
          : 'Snapshots saved in localStorage'}
      </span>
    </span>
  </label>

  <!-- One column, one gap: buttons and the snapshot list are spaced alike. -->
  <div class="flex flex-col gap-2">
    {#if status === 'connected'}
      <button class="btn h-11 w-full" onclick={ondisconnect}>Disconnect</button>
    {:else if status === 'disconnected' && hasDevice}
      <button class="btn btn-primary h-11 w-full" onclick={onconnect}>Reconnect</button>
      <button class="btn h-11 w-full" onclick={onforget}>Choose another device</button>
    {:else}
      {@const usbFirst = usbAvailable}
      {@const rememberedFirst = rememberedName !== null && !!onremembered && status === 'idle'}
      <!-- USB first where WebHID exists (desktop Chrome): no pairing mode, steadier link.
           Bluetooth first elsewhere (iPhone/Bluefy has no USB). -->
      {#snippet usbButton()}
        <button
          class="btn h-11 w-full {usbFirst ? 'btn-primary' : ''}"
          onclick={onusb}
          disabled={!usbAvailable || status === 'connecting'}
        >
          Connect via USB
        </button>
      {/snippet}
      {#if usbFirst}{@render usbButton()}{/if}
      {#if rememberedFirst}
        <button class="btn h-11 w-full {usbFirst ? '' : 'btn-primary'}" onclick={onremembered}>
          Reconnect to {rememberedName || 'last device'} via Bluetooth
        </button>
      {/if}
      <button
        class="btn h-11 w-full {usbFirst || rememberedFirst ? '' : 'btn-primary'}"
        onclick={onconnect}
        disabled={!available || status === 'connecting'}
      >
        {status === 'connecting'
          ? 'Connecting…'
          : rememberedName !== null
            ? 'Choose a Bluetooth device'
            : 'Connect via Bluetooth'}
      </button>
      {#if !usbFirst}{@render usbButton()}{/if}
    {/if}

    <nav class="overflow-hidden rounded-xl border border-zinc-800 text-sm">
      {#each showAll ? snapshots : snapshots.slice(0, SHOWN) as s (s.href)}
        <a
          href={s.href}
          class="flex h-11 items-center justify-between gap-3 border-b border-zinc-800 px-3 hover:bg-zinc-800/60"
        >
          <span class="truncate text-zinc-200">
            {s.title}<span class="text-zinc-500"> · {s.detail}</span>
          </span>
          <span class="shrink-0 text-xs text-zinc-500 tabular-nums">{s.when}</span>
        </a>
      {/each}
      {#if snapshots.length > SHOWN && !showAll}
        <button
          class="flex h-11 w-full items-center justify-center border-b border-zinc-800 px-3 text-zinc-400 hover:bg-zinc-800/60"
          onclick={() => (showAll = true)}
        >
          Show all {snapshots.length}
        </button>
      {/if}
      <a
        href="?replay&demo"
        class="flex h-11 items-center justify-center px-3 text-zinc-400 hover:bg-zinc-800/60"
      >
        View demo device
      </a>
    </nav>
  </div>

  {#if error}
    <p class="text-sm text-red-400">{error}</p>
  {/if}
</section>
