<script lang="ts">
  import type { ConfirmRequest } from '../device/scp';

  let { request, onanswer }: { request: ConfirmRequest; onanswer: (ok: boolean) => void } =
    $props();
</script>

<div
  class="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
  role="dialog"
  aria-modal="true"
  aria-labelledby="confirm-title"
>
  <div class="w-full max-w-md space-y-4 rounded-2xl border border-zinc-700 bg-zinc-900 p-5">
    <h2 id="confirm-title" class="text-base font-semibold text-zinc-50">
      Send {request.id}: {request.name}?
    </h2>
    <div>
      <p class="mb-1 text-xs text-zinc-500">Exact bytes to the control point (e16c6e20)</p>
      <p
        class="rounded-lg bg-zinc-950 p-3 font-mono text-sm break-all whitespace-pre-line text-amber-300"
      >
        {request.hex}
      </p>
    </div>
    <p class="text-sm text-zinc-300">
      Read-only per PROTOCOL.md. It should not change any device setting. Each frame is sent once;
      only the first write of a connection, which ILUMA always refuses (0x90), is retried.
    </p>
    <div class="flex justify-end gap-2">
      <button class="btn" onclick={() => onanswer(false)}>Cancel</button>
      <button class="btn btn-primary" onclick={() => onanswer(true)}>Send</button>
    </div>
  </div>
</div>
