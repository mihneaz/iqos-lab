<script lang="ts">
  import { scanLog } from './lib/device/events';
  import { IqosSession, type IqosState } from './lib/device/iqos';
  import {
    ScpCancelled,
    ScpClient,
    ScpDeviceError,
    ScpTimeout,
    ScpWriteRejected,
    type ConfirmRequest,
  } from './lib/device/scp';
  import {
    DEVICE_EPOCH_MS,
    HEAT_COUNT_S,
    READ_COMMANDS,
    estimateVolts,
    LOG_MAX_ENTRIES,
    logEntryRead,
    parseUsageCountersDuo,
    type Command,
  } from './lib/protocol/commands';
  import {
    buildSnapshot,
    CLOCK_UNSET_S,
    COUNTER_MODELS,
    DUO_MODELS,
    type ReadResult,
    type Snapshot,
  } from './lib/history/snapshot';
  import { loadSnapshots, saveSnapshot } from './lib/history/store';
  import { deviceSnapshots, snapshotRows } from './lib/history/rows';
  import { flush, pending, uploadsEnabled } from './lib/history/ingest';
  import { untrack } from 'svelte';
  import HistoryCard from './lib/ui/HistoryCard.svelte';
  import SnapshotMenu, { type MenuGroup } from './lib/ui/SnapshotMenu.svelte';
  import { MODEL_BY_KIND, type Dusn as DusnValue } from './lib/protocol/dusn';
  import { lookupModel } from './lib/protocol/models';
  import { fromHex, toHex } from './lib/protocol/hex';
  import { fmtWhen } from './lib/ui/when';
  import ConfirmWrite from './lib/ui/ConfirmWrite.svelte';
  import DeviceInfoCard, { type InfoRow, type InfoSection } from './lib/ui/DeviceInfoCard.svelte';
  import { FIXTURES } from './lib/fixtures';
  import { ReplayTransport } from './lib/transport/replay';
  import type { LogEntry } from './lib/transport/types';
  import { parseBattery, parseStatus, type BatteryReading } from './lib/protocol/gatt';
  import type { BatteryPoint } from './lib/device/events';
  import {
    CONNECT_TIMEOUT,
    WebBluetoothTransport,
    isWebBluetoothAvailable,
  } from './lib/transport/webbluetooth';
  import { WebHidTransport, isWebHidAvailable } from './lib/transport/webhid';
  import ActivityLine from './lib/ui/ActivityLine.svelte';
  import BatteryCard from './lib/ui/BatteryCard.svelte';
  import ConnectPanel, { type LiveStatus } from './lib/ui/ConnectPanel.svelte';
  import DeviceCard from './lib/ui/DeviceCard.svelte';
  import RawLog from './lib/ui/RawLog.svelte';
  import ReplayPanel from './lib/ui/ReplayPanel.svelte';
  import StatusCard from './lib/ui/StatusCard.svelte';
  import OverviewCard, { type Overview } from './lib/ui/OverviewCard.svelte';
  import DeviceGlyph from './lib/ui/DeviceGlyph.svelte';
  import FullLogCard, { type FullLog, type FullLogRow } from './lib/ui/FullLogCard.svelte';

  const available = isWebBluetoothAvailable();
  const usbAvailable = isWebHidAvailable();
  // Replay is a dev tool (UI checks without a device): only with ?replay in the URL.
  const devReplay = new URLSearchParams(location.search).has('replay');
  // ?replay&demo: a demo device (replay capture plus made-up readings), linked from the start screen.
  const demoInfo = devReplay && new URLSearchParams(location.search).has('demo');
  // ?replay&demo&snapshot=<ISO time>: the snapshot view, a stored reading shown like the demo.
  const snapshotAt = demoInfo ? new URLSearchParams(location.search).get('snapshot') : null;
  const viewed = snapshotAt ? (loadSnapshots().find((s) => s.at === snapshotAt) ?? null) : null;
  /** Demo device with made-up values (not a stored snapshot). */
  const madeUp = demoInfo && !snapshotAt;
  let mode: 'live' | 'replay' = $state(devReplay ? 'replay' : 'live');
  let tab: 'faults' | 'metadata' | 'log' = $state('metadata');

  let device: IqosState = $state({ errors: [] });
  let log: LogEntry[] = $state([]);
  // Model from DIS, or from the S1 serial when the browser hides DIS (Bluefy).
  let modelFromSerial: string | undefined = $state();
  const modelNumber = $derived(device.info?.modelNumber ?? modelFromSerial);
  const scan = $derived(scanLog(log, modelNumber));
  let session: IqosSession | undefined;

  // Models this app has been tested on (docs/DEVICES.md). Only a label now: reads run on every model.
  const TESTED_MODELS = ['M0001', 'M0004', 'M0011', 'DUO', 'IQOS 3.1'];
  const modelId = $derived(modelNumber?.trim().toUpperCase());
  const tested = $derived(modelId === undefined ? null : TESTED_MODELS.includes(modelId));
  let overview: Overview = $state(
    madeUp
      ? { sticks: 4321, puffs: 35870, lastStickMs: Date.now() - 42 * 60_000, avgSessionS: 320 }
      : {},
  );
  // DIS characteristics 2A24/2A28/2A29 missing (Bluefy): show one quiet line, not three errors.
  const isDisError = (e: string) => /^00002a2[489]:/.test(e);
  const disHidden = $derived(device.errors.some(isDisError));
  const shownErrors = $derived(device.errors.filter((e) => !isDisError(e)));
  // USB has no battery notification: the same card is filled from register reads instead.
  let usbBattery: BatteryReading | undefined = $state();
  let usbBatteryHistory: BatteryPoint[] = $state([]);
  const battery = $derived(device.battery ?? usbBattery);
  const batteryHistory = $derived(scan.battery.length ? scan.battery : usbBatteryHistory);
  /** SCP address of the holder (inner unit); the charger's own address is C0. */
  const HOLDER_ADDRESS = 0xc9;
  const USB_BATTERY_EVERY_MS = 60_000;

  // --- replay ---
  let selected = $state(FIXTURES[0]!.id);
  let speed = $state(1);
  let playing = $state(false);
  let replay: ReplayTransport | undefined;

  async function stopReplay() {
    replay?.stop();
    if (session?.transport === replay) {
      await session?.stop();
      session = undefined;
    }
    replay = undefined;
    playing = false;
  }

  async function play() {
    await stopReplay();
    const fx = FIXTURES.find((f) => f.id === selected)!;
    replay = new ReplayTransport(fx.capture, { speed });
    replay.onLog((e) => log.push(e));
    session = new IqosSession(replay, (s) => (device = s));
    playing = true;
    try {
      await session.start();
      await replay.play();
    } finally {
      playing = false;
    }
  }

  // --- live ---
  let live: WebBluetoothTransport | WebHidTransport | undefined;
  // Which link the next Connect/Reconnect uses.
  let liveKind: 'ble' | 'usb' = $state('ble');
  let liveStatus: LiveStatus = $state('idle');
  let liveError: string | null = $state(null);
  let liveName: string | null = $state(null);
  let hasDevice = $state(false);
  // USB has no device-info service and Bluefy (iPhone) hides it: the Device card then takes the
  // same facts from the serial (model), C0 firmware (R5) and the maker of the known model (USB:
  // vendor 2759 = Philip Morris Products S.A., its USB descriptor).
  let usbFirmware: string | undefined = $state();
  const onUsb = $derived.by(
    () =>
      (mode === 'live' && liveKind === 'usb' && liveStatus === 'connected') ||
      viewed?.transport === 'usb',
  );
  // Bluefy leaves DIS out of the service list, so nothing errors: the model number is simply missing.
  const disFallback = $derived.by(
    () => onUsb || (mode === 'live' && liveStatus === 'connected' && !device.info?.modelNumber),
  );
  const deviceShown: IqosState = $derived(
    disFallback
      ? {
          ...device,
          info: {
            ...device.info,
            sensitive: device.info?.sensitive ?? {},
            modelNumber: modelNumber,
            softwareRevision: device.info?.softwareRevision ?? usbFirmware,
            manufacturerName:
              device.info?.manufacturerName ??
              (onUsb || (modelId && lookupModel(modelId).known)
                ? 'Philip Morris Products S.A.'
                : undefined),
          },
          model: modelId ? lookupModel(modelId) : device.model,
        }
      : device,
  );

  // A device this origin was granted earlier (Chrome getDevices), offered on load.
  let remembered: BluetoothDevice | null = $state(null);
  // Off by default: a fresh page should start fresh (confusing on iPhone, 2026-12-14).
  // Add ?remember to the URL to get the offer back (Chrome only).
  if (available && new URLSearchParams(location.search).has('remember'))
    void WebBluetoothTransport.rememberedDevices().then((d) => (remembered = d[0] ?? null));

  async function connectRemembered() {
    if (!remembered) return;
    liveKind = 'ble';
    (liveTransport() as WebBluetoothTransport).adopt(remembered, true);
    await connect();
  }

  // Connection timing.
  let connectedAt: number | null = $state(null);
  let now = $state(Date.now());
  let manualDisconnect = false;
  let lastRun: { ms: number; name: string | null; manual: boolean } | null = $state(null);

  $effect(() => {
    if (connectedAt === null) return;
    const id = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(id);
  });

  function fmt(ms: number): string {
    const s = Math.floor(ms / 1000);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  }

  function note(message: string) {
    const t = live ? live.logElapsed() : 0;
    log.push({ t, at: new Date().toISOString(), dir: '--', op: 'info', message });
  }

  // --- SCP: device metadata (read-only) ---
  /** label replaces the item's label (event log: the event's name). */
  type Shown = { value: string; detail?: string; label?: string };
  interface InfoItem {
    cmd: Command;
    label: string;
    fmt: (v: unknown) => Shown;
    /** Only for these DIS model numbers (frames only ever read on that model). */
    models?: readonly string[];
  }
  const item = <T,>(
    cmd: Command<T>,
    label: string,
    fmt: (v: T) => Shown,
    models?: readonly string[],
  ): InfoItem => ({
    cmd,
    label,
    fmt: fmt as (v: unknown) => Shown,
    models,
  });
  type Dusn = ReturnType<typeof READ_COMMANDS.S1.parse>;
  const serial = (d: Dusn): Shown => ({
    value: d.kind ?? `unknown type (${d.platform}/${d.product})`,
    detail:
      `${d.text} · platform ${d.platform} / product ${d.product}` +
      (d.family ? ` · family ${d.family}` : ''),
  });
  const C = READ_COMMANDS;
  // Device clocks drift (ONE ~22 min fast, charger ~2 min slow, 2026-12-13). CLK is read
  // just before U2 so the last-session time can be corrected to real time.
  let clockOffsetMs: number | null = null;
  // Time the readings were taken: now, or the snapshot's time in the snapshot view.
  let readRefMs: number | null = null;
  // C0 0x80, read just before 0x81 so the charger voltage can be estimated.
  let voltFactor: number | null = null;
  const fmtOffset = (ms: number) => {
    const min = Math.round(Math.abs(ms) / 60000);
    return min === 0 ? 'in sync' : `${min} min ${ms > 0 ? 'fast' : 'slow'}`;
  };
  const fmtAgo = (ms: number) => {
    const min = Math.round(ms / 60000);
    if (min < 1) return 'just now';
    if (min < 90) return `${min} min ago`;
    const h = Math.round(min / 60);
    return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  };
  const fmtMinSec = (s: number) => {
    const t = Math.round(s);
    return `${Math.floor(t / 60)} min ${t % 60} s`;
  };
  const ONE_PIECE_MODELS = ['M0004', 'M0011'];
  const lockShown = (v: { raw: number; locked: boolean | null }): Shown => ({
    value: v.locked === false ? 'unlocked' : v.locked ? 'locked' : `unknown (raw ${v.raw})`,
  });
  // IQOS 3 DUO firmware never answers these (no reply, not error 2): each would only cost a
  // 1 s timeout (2026-12-14 sweeps, docs/REGISTERS.md).
  const SILENT_ON_DUO = new Set(['R18', 'DT']);
  // A timestamp within the first year after the 2010 epoch was written before the device's
  // clock was ever set (IQOS 3 DUO holder: an event at t = 3 s, a last-session record of 0):
  // CLOCK_UNSET_S, from the snapshot module.
  const unsetTime = (s: number, raw: Uint8Array): Shown => ({
    value: s === 0 ? 'none recorded' : 'before the clock was set',
    detail: `device time ${s} s after 2010-01-01 · raw ${toHex(raw)}`,
  });
  const INFO_PLAN: { title: string; items: InfoItem[]; timeline?: boolean; note?: string }[] = [
    {
      title: 'Device (C0)',
      items: [
        item(C.S1, 'Serial', serial),
        item(C.R3, 'Codentify', (v) => ({ value: v })),
        item(C.R5, 'Firmware', (v) => ({ value: v.text })),
        // C0 0x80 / 0x81 / 0x85: layouts from okhsunrog's USB branch (docs/PRIOR_ART.md); these
        // frames were already read on these models in our sweeps. The ONE answers differently.
        item(
          C.BF,
          'Voltage factor',
          (v) => {
            voltFactor = v.factor;
            return { value: String(v.factor), detail: `raw ${toHex(v.raw)}` };
          },
          ['M0001'],
        ),
        item(
          C.BC,
          'Charger battery',
          (v) => {
            const volts = voltFactor === null ? undefined : estimateVolts(v.voltageRaw, voltFactor);
            return {
              value: `${v.percent}% · ${v.tempC} °C`,
              detail:
                (volts ? `≈${volts.toFixed(2)} V (estimate) · ` : '') +
                `voltage raw ${v.voltageRaw} · raw ${toHex(v.raw)}`,
            };
          },
          ['M0001', ...DUO_MODELS],
        ),
        item(
          C.HL,
          'Holder',
          (v) => ({
            value: v.present === true ? 'in' : v.present === false ? 'out' : `unknown (${v.link})`,
            detail: `state ${v.state} · raw ${toHex(v.raw)}`,
          }),
          ['M0001'],
        ),
        item(
          C.OB,
          'Battery',
          (v) => ({
            value: `${v.percent}% · ${v.tempC} °C`,
            detail: `C0 0x181 · first u16 ${v.unknown} (meaning unknown) · raw ${toHex(v.raw)}`,
          }),
          ONE_PIECE_MODELS,
        ),
        item(C.R10, 'Brightness', (v) => ({
          value: v.level === 'unknown' ? `${v.raw} (0x${toHex([v.raw])})` : `${v.level} (${v.raw})`,
        })),
        item(C.R7, 'Register 0x84 (temp?)', (v) => ({
          value: 'layout unknown',
          detail: toHex(v.payload),
        })),
      ],
    },
    {
      title: 'Holder / inner unit (C9)',
      items: [
        item(C.U1, 'Lifetime use', (v) => {
          // Layout verified only on ILUMA (M0001 charger, M0004 ONE). The IQOS 3 DUO replies
          // with 14 bytes too, but the ILUMA decode gives nonsense there (29 959 974 sticks).
          const duo = !!modelId && DUO_MODELS.includes(modelId);
          if (duo) v = parseUsageCountersDuo(v.raw);
          else if (!modelId || !COUNTER_MODELS.includes(modelId))
            return { value: 'layout not decoded for this model', detail: `raw ${toHex(v.raw)}` };
          overview.sticks = v.sticks;
          overview.puffs = v.puffs;
          overview.avgSessionS = v.sticks ? v.usageSeconds / v.sticks : undefined;
          return {
            value:
              `${v.sticks.toLocaleString()} sticks` +
              (v.puffs !== undefined ? ` · ${v.puffs.toLocaleString()} puffs` : ''),
            detail:
              (duo ? 'puffs field unconfirmed on IQOS 3 DUO · ' : '') +
              `~${Math.round(v.usageSeconds / 3600).toLocaleString()} h of sessions` +
              (v.sticks ? ` · ~${fmtMinSec(v.usageSeconds / v.sticks)} per stick` : '') +
              ` (≈${HEAT_COUNT_S} s per count, measured)` +
              (v.puffs !== undefined && v.sticks
                ? ` · ${(v.puffs / v.sticks).toFixed(1)} puffs/stick`
                : ''),
          };
        }),
        item(C.CLK, 'Device clock', (v) => {
          clockOffsetMs = v.ms - (readRefMs ?? Date.now());
          return { value: fmtOffset(clockOffsetMs), detail: new Date(v.ms).toLocaleString() };
        }),
        item(C.U2, 'Last stick', (v) => {
          if (v.deviceSeconds < CLOCK_UNSET_S) return unsetTime(v.deviceSeconds, v.raw);
          const deviceMs = DEVICE_EPOCH_MS + v.deviceSeconds * 1000;
          const real = deviceMs - (clockOffsetMs ?? 0);
          overview.lastStickMs = real;
          return {
            value: new Date(real).toLocaleString([], {
              year: 'numeric',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            }),
            detail:
              `${fmtAgo(Date.now() - real)}` +
              (v.lengthS ? ` · heated ${fmtMinSec(v.lengthS)}` : '') +
              (modelId && DUO_MODELS.includes(modelId) ? ' · a reboot also sets this on DUO' : '') +
              (clockOffsetMs === null
                ? ' · device clock, uncorrected'
                : ' · corrected for clock drift') +
              ` · raw ${toHex(v.raw)}`,
          };
        }),
        item(
          C.HB,
          'Holder battery',
          (v) => ({
            value: `${v.percent}%`,
            detail: `health ${v.health} · capacity ${v.capacity} (units unknown) · raw ${toHex(v.raw)}`,
          }),
          ['M0001'],
        ),
        item(
          C.HP,
          'Holder battery',
          (v) => ({ value: `${v.percent}%`, detail: `C9 0x90 · raw ${toHex(v.raw)}` }),
          DUO_MODELS,
        ),
        item(C.S2, 'Serial', serial),
        item(C.R4, 'Codentify', (v) => ({ value: v })),
        item(C.R6, 'Firmware', (v) => ({ value: v.text })),
        item(C.R11, 'Vibrations', (v) => {
          const on = [
            v.heatingStart && 'heating start',
            v.startingToUse && 'starting to use',
            v.puffEnd && 'puff end',
            v.manuallyTerminated && 'manually terminated',
          ].filter(Boolean);
          return { value: on.length ? on.join(', ') : 'all off', detail: `marker ${v.marker}` };
        }),
        item(C.R18, 'Lock state', lockShown),
        item(C.R18D, 'Lock state', lockShown, ONE_PIECE_MODELS),
      ],
    },
    {
      title: 'Settings (experimental, names unknown)',
      items: [
        item(C.DT, 'Early date stamp', (v) => ({
          value: new Date(DEVICE_EPOCH_MS + v.deviceSeconds * 1000).toLocaleDateString(),
          detail: 'manufacture or first use? device clock',
        })),
        ...([C.G1, C.G2, C.G3, C.G4, C.G5] as const).map((c, i) =>
          item(c, i === 0 ? 'Flag 0x89/01 (Auto Start?)' : `Flag 0x89/0${i + 1}`, flagShown, [
            'M0004',
          ]),
        ),
        item(C.R16, 'Auto Start (flag 0x93/01)', (v) => ({ value: v.on ? 'on' : `raw ${v.raw}` }), [
          'M0001',
        ]),
        item(
          C.CV,
          'Charge-start vibration?',
          (v) => ({
            value: v.on === null ? `raw ${v.raw}` : v.on ? 'on' : 'off',
            detail: 'sub 02, [R] coding 00 = on / 09 = off',
          }),
          ['M0001'],
        ),
      ],
    },
  ];
  function logShown(v: ReturnType<typeof C.EV0.parse>): Shown {
    const label =
      v.kind === 'boot'
        ? `Restarted${v.firmware ? ` · firmware ${v.firmware}` : ''}`
        : v.kind === 'powerUp'
          ? 'Powered up after flat battery'
          : v.type === 0x03
            ? `Flag event (type 03, paired; meaning unknown)`
            : `Unknown event (type ${toHex([v.type])})`;
    const extra =
      v.kind === 'boot' && v.reason !== undefined ? ` · reason? ${toHex([v.reason])}` : '';
    // The clock had reset (flat battery): still show the device's own timestamp, marked.
    if (v.deviceSeconds < CLOCK_UNSET_S)
      return {
        value: `${new Date(DEVICE_EPOCH_MS + v.deviceSeconds * 1000).toLocaleString([], {
          year: 'numeric',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'UTC',
        })}`,
        label,
        detail: `device clock after a reset, real date unknown · type ${toHex([v.type])}${extra} · raw ${toHex(v.raw)}`,
      };
    const real = DEVICE_EPOCH_MS + v.deviceSeconds * 1000 - (clockOffsetMs ?? 0);
    return {
      value: new Date(real).toLocaleString([], {
        year: 'numeric',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }),
      label,
      detail: `${fmtAgo(Date.now() - real)} · type ${toHex([v.type])}${extra} · raw ${toHex(v.raw)}`,
    };
  }
  function flagShown(v: { sub: number; value: number }): Shown {
    return { value: v.value === 1 ? 'on' : v.value === 0 ? 'off' : `raw ${v.value}` };
  }
  function planFor(modelNumber: string | undefined) {
    const m = modelNumber?.trim().toUpperCase();
    return INFO_PLAN.map((s) => ({
      ...s,
      items: s.items.filter(
        (i) =>
          (!i.models || (m !== undefined && i.models.includes(m))) &&
          !(m !== undefined && DUO_MODELS.includes(m) && SILENT_ON_DUO.has(i.cmd.id)) &&
          // One-piece devices keep the lock on C0 (R18D); C9 only answers error 2 there.
          !(m !== undefined && ONE_PIECE_MODELS.includes(m) && i.cmd.id === 'R18'),
      ),
    })).filter((s) => s.items.length);
  }
  const infoPlan = $derived(planFor(modelNumber));
  const INFO_COMMANDS = $derived(infoPlan.flatMap((s) => s.items.map((i) => i.cmd)));

  let scp: ScpClient | undefined;
  let infoBusy = $state(false);
  let infoSections: InfoSection[] = $state([]);
  // Made-up values for the demo device (never real device data).
  const DEMO_VALUES: Record<string, [string, string?]> = {
    S1: ['ILUMA ONE (one-piece)', 'demo serial'],
    R3: ['DEMO0CODENTIFY'],
    R5: ['v141.4.1'],
    R10: ['60 (0x3C)'],
    OB: ['68% · 31 °C'],
    HP: ['100%'],
    R7: ['layout unknown', '00 00 00 00'],
    BF: ['523'],
    BC: ['71% · 27 °C', '≈3.90 V (estimate)'],
    HL: ['in'],
    HB: ['100%', 'health 97 · capacity 187 (units unknown)'],
    U1: ['4,321 sticks · 35,870 puffs', 'heating counter ~470 h · 8.3 puffs/stick'],
    CLK: ['in sync'],
    U2: ['42 min ago'],
    S2: ['ILUMA ONE inner unit', 'demo serial'],
    R4: ['DEMO1CODENTIFY'],
    R6: ['v141.4.1'],
    R11: ['heating start, puff end'],
    R18: ['unlocked'],
    R18D: ['unlocked'],
  };
  if (madeUp)
    infoSections = INFO_PLAN.map((sec) => ({
      title: sec.title,
      timeline: sec.timeline,
      note: sec.note,
      rows: sec.items.map((i) => ({
        id: i.cmd.id,
        label: i.label,
        value: DEMO_VALUES[i.cmd.id]?.[0] ?? 'demo value',
        detail: DEMO_VALUES[i.cmd.id]?.[1],
        status: 'ok' as const,
      })),
    }));
  let infoAt: string | null = $state(madeUp ? '12:00:00' : null);
  let confirmReq: ConfirmRequest | null = $state(null);
  let confirmAnswer: ((ok: boolean) => void) | undefined;

  function askConfirm(req: ConfirmRequest): Promise<boolean> {
    confirmReq = req;
    return new Promise((resolve) => (confirmAnswer = resolve));
  }

  function answer(ok: boolean) {
    note(`${confirmReq?.id ?? '?'} ${ok ? 'confirmed by user' : 'cancelled by user'}`);
    confirmReq = null;
    confirmAnswer?.(ok);
    confirmAnswer = undefined;
  }

  function failedRow(base: Pick<InfoRow, 'id' | 'label'>, e: unknown): InfoRow {
    if (e instanceof ScpDeviceError)
      return e.code === 2
        ? { ...base, value: 'not supported', detail: 'device error 2', status: 'unsupported' }
        : { ...base, value: `device error ${e.code}`, detail: toHex(e.raw), status: 'error' };
    if (e instanceof ScpTimeout) return { ...base, value: 'no reply', status: 'error' };
    if (e instanceof ScpWriteRejected)
      return {
        ...base,
        value: 'refused by device',
        detail: 'write rejected twice',
        status: 'error',
      };
    if (e instanceof ScpCancelled) return { ...base, value: 'cancelled', status: 'error' };
    return { ...base, value: 'failed', detail: (e as Error).message, status: 'error' };
  }

  async function readInfo() {
    if (!live || liveStatus !== 'connected') return;
    scp ??= new ScpClient(live, { confirm: askConfirm, note });
    // Reads run without asking, on every model. Writes still ask.
    scp.preapproveReads(
      INFO_COMMANDS,
      tested ? `tested model ${modelId}` : 'read-only, untested model',
    );
    infoBusy = true;
    try {
      const ok = await scp.confirmBatch(
        'INFO',
        `Read device info (${INFO_COMMANDS.length} read commands)`,
        INFO_COMMANDS,
      );
      if (!ok) return;
      const plan = infoPlan;
      const out: InfoSection[] = plan.map((s) => ({
        title: s.title,
        timeline: s.timeline,
        note: s.note,
        rows: s.items.map((i) => ({ id: i.cmd.id, label: i.label, value: '…', status: 'pending' })),
      }));
      infoSections = out;
      // If the device refuses a write (after its one retry), it is refusing the control point
      // right now: stop instead of sending the rest into the same refusal.
      let refused = false;
      // C9 = the holder. On the charger (M0001) with the holder out, C9 reads time out
      // (2026-12-14, docs/REGISTERS.md). After the first such timeout, skip the rest.
      let holderGone = false;
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
      const got = new Map<string, unknown>();
      // Everything this read produced, raw bytes included, for the local snapshot.
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
      const results = new Map<string, ReadResult>();
      voltFactor = null;
      for (const [si, section] of plan.entries()) {
        for (const [ri, it] of section.items.entries()) {
          const base = { id: it.cmd.id, label: it.label };
          let row: InfoRow;
          if (refused) {
            out[si]!.rows[ri] = { ...base, value: 'not sent', status: 'unsupported' };
            continue;
          }
          if (holderGone && it.cmd.address === HOLDER_ADDRESS) {
            out[si]!.rows[ri] = {
              ...base,
              value: 'holder not linked',
              detail: 'not sent · lid open or holder out',
              status: 'unsupported',
            };
            continue;
          }
          try {
            const r = await scp.send(it.cmd);
            got.set(it.cmd.id, r.value);
            results.set(it.cmd.id, { ok: true, value: r.value, raw: r.raw });
            const shown = it.fmt(r.value);
            // The charger says the holder is out: skip the holder reads instead of timing out.
            if (it.cmd.id === 'HL' && (r.value as { present: boolean | null }).present === false)
              holderGone = true;
            row =
              r.frame.checksumOk === false
                ? { ...base, ...shown, detail: `CRC mismatch · ${toHex(r.raw)}`, status: 'error' }
                : { ...base, ...shown, status: 'ok' };
          } catch (e) {
            row = failedRow(base, e);
            results.set(it.cmd.id, {
              ok: false,
              error: row.value,
              ...(e instanceof ScpDeviceError ? { code: e.code, raw: e.raw } : {}),
            });
            if (e instanceof ScpWriteRejected) refused = true;
            if (
              e instanceof ScpTimeout &&
              it.cmd.address === HOLDER_ADDRESS &&
              // USB has no holder-state notification: the first holder timeout says enough.
              (battery?.holderConnected === false || live?.kind === 'webhid')
            ) {
              holderGone = true;
              row = { ...row, value: 'no reply, holder not linked' };
            }
          }
          out[si]!.rows[ri] = row;
          infoSections = out.map((s) => ({ ...s, rows: [...s.rows] }));
        }
      }
      infoSections = out.map((s) => ({ ...s, rows: [...s.rows] }));
      infoAt = new Date().toLocaleTimeString();
      usbFirmware = (got.get('R5') as { text: string } | undefined)?.text;
      liveSerial = (got.get('S1') as DusnValue | undefined)?.text ?? liveSerial;
      if (live?.kind === 'webhid') setUsbBattery(got, holderGone);
      if (remember) storeSnapshot(results);
    } finally {
      infoBusy = false;
    }
  }

  // --- Local snapshots: one per info read, for diffs of the lifetime counters over time ---
  function storeSnapshot(results: Map<string, ReadResult>) {
    const usb = live?.kind === 'webhid';
    const snap = buildSnapshot({
      at: new Date(),
      transport: usb ? 'usb' : 'ble',
      model: modelId ?? null,
      results,
      bleBattery:
        !usb && device.battery
          ? { unit: device.battery.chargerPercent, holder: device.battery.holderPercent }
          : undefined,
    });
    if (!snap.unit) return note('Snapshot not saved: no serial');
    snap.name = usb ? null : liveName;
    const hex = (b?: Uint8Array) => (b ? toHex(b) : undefined);
    snap.gatt = usb
      ? null
      : {
          model: device.info?.modelNumber,
          firmware: device.info?.softwareRevision,
          manufacturer: device.info?.manufacturerName,
          battery: hex(device.battery?.raw),
          status: hex(device.status?.raw),
          unknown15c3: hex(device.unknown15c3),
        };
    note(saveSnapshot(snap) ? 'Snapshot saved' : 'Snapshot not saved: storage unavailable');
    snapshots = loadSnapshots();
    if (snap.counters?.serial) counterSerial = snap.counters.serial;
    void upload();
  }

  // "Remember device" (start screen): off = no snapshots saved and nothing uploaded.
  const REMEMBER_KEY = 'iqos.remember.v2'; // v2: default flipped to on
  // On unless turned off.
  let remember = $state(localStorage.getItem(REMEMBER_KEY) !== '0');
  $effect(() => localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0'));

  // --- Upload to the ingest endpoint set at build time (none set: off), in the background: every unsent snapshot, on save,
  // page load, when the network comes back, and every 5 minutes while some are waiting ---
  async function upload() {
    if (!uploadsEnabled || demoInfo || !remember || !pending(snapshots).length) return;
    const r = await flush(snapshots);
    if (r.status === 'busy') return;
    if (r.status === 'ok' && r.sent) note(`Uploaded ${r.sent} snapshot${r.sent === 1 ? '' : 's'}`);
    if (r.status === 'bad-token' || r.status === 'failed') note(`Upload failed: ${r.detail}`);
  }
  $effect(() => {
    if (!uploadsEnabled || !remember) return;
    untrack(() => void upload());
    const on = () => void upload();
    window.addEventListener('online', on);
    const retry = setInterval(on, 5 * 60_000);
    return () => {
      window.removeEventListener('online', on);
      clearInterval(retry);
    };
  });
  let snapshots: Snapshot[] = $state(madeUp ? demoSnapshots() : loadSnapshots());
  /** C9 serial of the unit read last (the holder on two-piece models): whose history to show. */
  let counterSerial: string | null = $state(madeUp ? 'demo' : (viewed?.counters?.serial ?? null));
  /** C0 serial of the connected device, once read: picks its snapshots for the banner menu. */
  let liveSerial: string | null = $state(null);
  // History card: every snapshot of the device on screen (by its own serial or its holder's).
  const historyUnit = $derived(viewed ? (viewed.unit?.serial ?? null) : liveSerial);
  const historyRows = $derived(
    snapshotRows(deviceSnapshots(snapshots, historyUnit, counterSerial)),
  );
  // Start-screen list: stored snapshots, newest first, each opening the snapshot view.
  const snapshotLinks = $derived(
    madeUp
      ? []
      : [...snapshots]
          .sort((a, b) => b.at.localeCompare(a.at))
          .map((s) => ({
            at: s.at,
            unitSerial: s.unit?.serial ?? null,
            href: `?replay&demo&snapshot=${encodeURIComponent(s.at)}`,
            title:
              (s.model ? lookupModel(s.model).name : null) ?? s.unit?.kind ?? s.model ?? 'Device',
            when: fmtWhen(s.at, now),
            detail: [
              s.transport === 'usb' ? 'USB' : 'Bluetooth',
              s.counters ? `${s.counters.sticks.toLocaleString()} sticks` : null,
            ]
              .filter(Boolean)
              .join(' · '),
          })),
  );
  // Banner menu: snapshots grouped by device, this device first. In the live view the ones from
  // this connection are left out; the menu is hidden when nothing else is left to pick.
  const menuSerial = $derived(viewed ? (viewed.unit?.serial ?? null) : liveSerial);
  const menuGroups: MenuGroup[] = $derived.by(() => {
    if (!viewed && !liveSerial) return [];
    const since = !viewed && connectedAt ? new Date(connectedAt).toISOString() : null;
    const links = snapshotLinks.filter((l) => !since || l.at < since);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
    const byDevice = new Map<string, typeof links>();
    for (const l of links) {
      const k = l.unitSerial ?? '?';
      byDevice.set(k, [...(byDevice.get(k) ?? []), l]);
    }
    const item = (l: (typeof links)[number]) => ({
      href: l.href,
      label: `${l.when} · ${l.detail}`,
    });
    const groups: MenuGroup[] = [];
    const own = menuSerial ? byDevice.get(menuSerial) : undefined;
    const name = (serial: string, ls: typeof links) =>
      `${ls[0]!.title}${serial === '?' ? '' : ` · …${serial.slice(-4)}`}`;
    if (own?.length)
      groups.push({ label: `${name(menuSerial!, own)} (this device)`, items: own.map(item) });
    for (const [serial, ls] of byDevice)
      if (serial !== menuSerial) groups.push({ label: name(serial, ls), items: ls.map(item) });
    return groups;
  });
  const menuCount = $derived(menuGroups.reduce((n, g) => n + g.items.length, 0));
  // ‹ › in the snapshot view: neighbours among this device's snapshots (list is newest first).
  const sameDevice = $derived(
    menuGroups[0]?.label.endsWith('(this device)') ? menuGroups[0].items : [],
  );
  const viewedIndex = $derived(
    viewed ? sameDevice.findIndex((i) => i.href.endsWith(encodeURIComponent(viewed.at))) : -1,
  );
  // Demo: made-up history, never device data. One day without a reading.
  function demoSnapshots(): Snapshot[] {
    const base = buildSnapshot({
      at: new Date(),
      transport: 'ble',
      model: 'M0004',
      results: new Map(),
    });
    const perDay = [0, 14, 17, 11, 19, 0, 16, 13];
    let sticks = 4200;
    return perDay
      .map((n, i) => {
        sticks += n;
        // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
        const at = new Date(Date.now() - (perDay.length - 1 - i) * 86400000);
        at.setMinutes(at.getMinutes() - 42); // latest one 42 min ago
        return {
          ...base,
          at: at.toISOString(),
          counters: {
            serial: 'demo',
            sticks,
            puffs: sticks * 8,
            heatCounts: sticks * 820,
            usageSeconds: sticks * 360,
          },
        };
      })
      .filter((_, i) => i !== 5);
  }

  // --- USB battery: the Battery card from register reads (no notification over USB) ---
  const BATTERY_IDS = new Set(['BC', 'HL', 'HB', 'OB', 'HP']);
  const REG_NAME: Record<string, string> = {
    BC: 'C0 0x81',
    HL: 'C0 0x85',
    HB: 'C9 0x91',
    OB: 'C0 0x181',
    HP: 'C9 0x90',
  };
  type Pct = { percent: number; tempC?: number };
  function setUsbBattery(got: Map<string, unknown>, holderGone: boolean) {
    const main = (got.get('OB') ?? got.get('BC')) as Pct | undefined;
    if (!main) return;
    const holder = (got.get('HB') ?? got.get('HP')) as Pct | undefined;
    const link = got.get('HL') as { present: boolean | null } | undefined;
    const holderConnected = link?.present ?? (holder ? true : !holderGone && !got.has('OB'));
    usbBattery = {
      raw: new Uint8Array(),
      flags: 0,
      holderConnected,
      chargerPercent: main.percent,
      holderPercent: holderConnected && holder ? holder.percent : null,
      hypothesis: { temperatureC: main.tempC ?? null, voltageMv: null },
      onePiece: got.has('OB'),
      source: `USB · ${[...got.keys()]
        .filter((k) => BATTERY_IDS.has(k))
        .map((k) => REG_NAME[k])
        .join(' · ')}`,
    };
    usbBatteryHistory = [
      ...usbBatteryHistory,
      { at: Date.now(), charger: main.percent, holder: usbBattery.holderPercent },
    ];
  }
  /** Re-reads only the battery registers of the current plan (USB, every minute). */
  async function refreshUsbBattery() {
    if (!scp || live?.kind !== 'webhid' || liveStatus !== 'connected' || infoBusy || logBusy)
      return;
    const cmds = infoPlan
      .flatMap((s) => s.items.map((i) => i.cmd))
      .filter((c) => BATTERY_IDS.has(c.id));
    if (!cmds.length) return;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
    const got = new Map<string, unknown>();
    let holderGone = false;
    for (const cmd of cmds) {
      if (holderGone && cmd.address === HOLDER_ADDRESS) continue;
      try {
        const r = await scp.send(cmd);
        got.set(cmd.id, r.value);
        if (cmd.id === 'HL' && (r.value as { present: boolean | null }).present === false)
          holderGone = true;
      } catch (e) {
        if (e instanceof ScpTimeout && cmd.address === HOLDER_ADDRESS) holderGone = true;
        else return; // device busy or gone: try again next minute
      }
    }
    setUsbBattery(got, holderGone);
  }
  $effect(() => {
    if (liveStatus !== 'connected' || liveKind !== 'usb') return;
    const id = setInterval(() => void refreshUsbBattery(), USB_BATTERY_EVERY_MS);
    return () => clearInterval(id);
  });

  // --- whole event log (button; one read per entry) ---
  // Demo: made-up entries, never device data.
  const demoRow = (index: number, at: string, label: string) => ({
    index,
    value: new Date(at).toLocaleString([], {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }),
    label: `${label} · demo`,
    ms: Date.parse(at),
  });
  const demoLog = (
    title: string,
    address: number,
    side: FullLog['side'],
    rows: FullLogRow[],
  ): FullLog => ({
    title,
    address,
    side,
    rows,
    next: rows.length,
    zeros: 0,
    done: false,
    stop: '',
    kinds: { boot: rows.length, powerUp: 0, flag: 0, other: 0 },
  });
  let fullLogs: FullLog[] = $state(
    demoInfo
      ? [
          demoLog('Charger', 0xc0, 'left', [
            demoRow(0, '2026-12-14T11:42:30', 'Restarted'),
            demoRow(1, '2026-12-11T17:40:00', 'Restarted'),
          ]),
          demoLog('Holder', 0xc9, 'right', [
            demoRow(0, '2026-12-14T19:24:00', 'Restarted'),
            demoRow(1, '2026-12-14T11:42:00', 'Restarted'),
            demoRow(2, '2026-12-13T20:21:00', 'Powered up after flat battery'),
          ]),
        ]
      : [],
  );
  let logBusy = $state(false);
  const RECENT_LOG = 5;
  const PAGE_LOG = 10;
  const logsFull = $derived(fullLogs.length > 0 && fullLogs.every((l) => l.done));
  /**
   * Reads up to `count` more entries of each log, from where the last read stopped
   * (`fresh`: start over at entry 0). One read per entry; the device has no batch form.
   */
  async function readLogs(count: number, fresh = false) {
    if (!live || liveStatus !== 'connected' || logBusy || infoBusy) return;
    scp ??= new ScpClient(live, { confirm: askConfirm, note });
    const onePiece = !!modelId && ONE_PIECE_MODELS.includes(modelId);
    if (fresh || !fullLogs.length) {
      const units: [string, number, FullLog['side']][] = [
        // Charger on the left, holder on the right.
        ...(onePiece || !modelId
          ? []
          : ([['Charger', 0xc0, 'left']] as [string, number, FullLog['side']][])),
        [onePiece ? 'Device' : 'Holder', HOLDER_ADDRESS, 'right'],
      ];
      fullLogs = units.map(([title, address, side]) => ({
        title,
        address,
        side,
        rows: [],
        next: 0,
        zeros: 0,
        done: false,
        stop: '',
        kinds: { boot: 0, powerUp: 0, flag: 0, other: 0 },
      }));
    }
    logBusy = true;
    try {
      for (const lg of fullLogs) {
        if (lg.done) continue;
        if (lg.address === HOLDER_ADDRESS && battery?.holderConnected === false) {
          lg.stop = 'holder not linked';
          continue;
        }
        const end = Math.min(LOG_MAX_ENTRIES, lg.next + count);
        scp.preapproveReads(
          Array.from({ length: end - lg.next }, (_, k) => logEntryRead(lg.address, lg.next + k)),
          'event log, read-only',
        );
        for (; lg.next < end; lg.next++) {
          const i = lg.next;
          let v: ReturnType<typeof C.EV0.parse>;
          try {
            v = (await scp.send(logEntryRead(lg.address, i))).value;
          } catch (e) {
            lg.done = true;
            lg.stop =
              e instanceof ScpDeviceError
                ? 'end of log'
                : e instanceof ScpTimeout
                  ? `no reply at entry ${i}`
                  : `stopped: ${(e as Error).message}`;
            break;
          }
          if (v.raw.subarray(1).every((b) => b === 0)) {
            if (++lg.zeros >= 3) {
              lg.done = true;
              lg.stop = 'end of log';
              break;
            }
            continue;
          }
          lg.zeros = 0;
          if (v.kind === 'boot') lg.kinds.boot++;
          else if (v.kind === 'powerUp') lg.kinds.powerUp++;
          else if (v.type === 0x03) lg.kinds.flag++;
          else lg.kinds.other++;
          const shown = logShown(v);
          lg.rows.push({
            index: i,
            label: shown.label ?? '',
            value: shown.value,
            detail: shown.detail,
            ms:
              v.deviceSeconds < CLOCK_UNSET_S
                ? null
                : DEVICE_EPOCH_MS + v.deviceSeconds * 1000 - (clockOffsetMs ?? 0),
          });
          fullLogs = [...fullLogs];
        }
        if (!lg.done && lg.next >= LOG_MAX_ENTRIES) {
          lg.done = true;
          lg.stop = `stopped at ${LOG_MAX_ENTRIES} entries`;
        }
        fullLogs = [...fullLogs];
      }
      note(
        fullLogs
          .map((l) => `${l.title} log: ${l.rows.length} entries${l.done ? `, ${l.stop}` : ''}`)
          .join('; '),
      );
    } finally {
      logBusy = false;
    }
  }
  // Entries read so far across the logs (tab label): "10+" after the newest five of each.
  const faultCount = $derived(fullLogs.reduce((n, l) => n + l.rows.length, 0));
  async function refreshAll() {
    await readInfo();
    await readLogs(RECENT_LOG, true);
  }

  function dropScp() {
    scp?.dispose();
    scp = undefined;
    if (confirmAnswer) answer(false);
  }

  function liveTransport(): WebBluetoothTransport | WebHidTransport {
    const want = liveKind === 'usb' ? 'webhid' : 'webbluetooth';
    if (live && live.kind !== want) {
      live.forget();
      live = undefined;
    }
    if (!live) {
      live = liveKind === 'usb' ? new WebHidTransport() : new WebBluetoothTransport();
      live.onLog((e) => log.push(e));
      live.onDisconnect(() => {
        dropScp();
        if (connectedAt !== null) {
          lastRun = { ms: Date.now() - connectedAt, name: liveName, manual: manualDisconnect };
          note(
            `connection lasted ${fmt(lastRun.ms)}${manualDisconnect ? ' · disconnected by user' : ''}`,
          );
        }
        const dropped = !manualDisconnect && lastRun !== null;
        const ran = lastRun;
        connectedAt = null;
        manualDisconnect = false;
        // Back to a fresh page, as on first load.
        resetLive();
        if (dropped && ran)
          liveError = `${ran.name ?? 'The device'} disconnected after ${fmt(ran.ms)}.`;
      });
    }
    return live;
  }

  function describe(e: unknown): string {
    const err = e as DOMException;
    if (err?.name === 'NotFoundError' && liveKind === 'usb')
      return "No device chosen. Plug the device in with a data cable (a charge-only cable won't show it) and try again.";
    if (err?.name === 'NotFoundError')
      return 'No device chosen. Wake the device (ILUMA: short press; DUO: take the holder out or put it in) and try again.';
    if (err?.name === 'SecurityError')
      return 'Blocked by the browser: the page must be served over HTTPS.';
    if (err?.name === 'NetworkError') return 'Connection failed. Is the device awake and in range?';
    const msg = err?.message ?? String(e);
    if (msg === CONNECT_TIMEOUT)
      return 'The device did not accept the connection within 20 s. Disconnect it everywhere else (another tab or computer), put it in pairing mode, and try again.';
    // Bluefy sometimes rejects with a bare code such as "2".
    if (!msg || /^\d+$/.test(msg.trim()))
      return `Bluetooth error from the browser (${err?.name ?? 'code'} ${msg || '?'}). Put the device in pairing mode and press Connect again.`;
    return msg;
  }

  const err2text = (e: unknown) => {
    const x = e as DOMException;
    return `${x?.name ?? 'Error'} ${x?.message ?? String(e)}`.trim();
  };

  /** Bluefy hides DIS: read the C0 serial (one read, no confirm) to learn the model. */
  async function identifyFromSerial() {
    if (!live) return;
    scp ??= new ScpClient(live, { confirm: askConfirm, note });
    scp.preapproveReads([C.S1], 'identify model, device info service unavailable');
    try {
      const r = await scp.send(C.S1);
      const d = r.value as DusnValue;
      modelFromSerial = MODEL_BY_KIND[`${d.platform}/${d.product}`];
      note(
        modelFromSerial
          ? `model ${modelFromSerial} from serial`
          : `serial ${d.platform}/${d.product}, model unknown`,
      );
    } catch (e) {
      note(`serial read failed: ${err2text(e)}`);
    }
  }

  /** `via` comes from the USB button; Connect/Reconnect pass a click event and keep the last link. */
  async function connect(via?: unknown) {
    if (via === 'usb' || via === 'ble') liveKind = via;
    const t = liveTransport();
    liveError = null;
    liveStatus = 'connecting';
    try {
      session = new IqosSession(t, (s) => (device = s));
      await session.start();
      liveName = t.deviceName;
      hasDevice = t.hasDevice;
      liveStatus = 'connected';
      remembered = null;
      connectedAt = Date.now();
      now = connectedAt;
      lastRun = null;
      overview = {};
      infoSections = [];
      infoAt = null;
      modelFromSerial = undefined;
      usbBattery = undefined;
      usbBatteryHistory = [];
      usbFirmware = undefined;
      fullLogs = [];
      if (!device.info?.modelNumber) await identifyFromSerial();
      void refreshAll();
    } catch (e) {
      liveError = describe(e);
      note(`connect failed: ${err2text(e)}`);
      // Start clean: the next Connect opens the chooser again instead of retrying this device.
      t.forget();
      session = undefined;
      hasDevice = false;
      liveStatus = 'idle';
    }
  }

  async function disconnect() {
    manualDisconnect = true;
    await session?.stop();
    resetLive();
  }

  /** Everything the page shows about a device goes back to its first-load state. */
  function resetLive() {
    live?.forget();
    session = undefined;
    device = { errors: [] };
    log = [];
    overview = {};
    infoSections = [];
    infoAt = null;
    modelFromSerial = undefined;
    usbBattery = undefined;
    usbBatteryHistory = [];
    fullLogs = [];
    liveName = null;
    hasDevice = false;
    lastRun = null;
    liveError = null;
    liveStatus = 'idle';
    tab = 'metadata';
  }

  function forget() {
    live?.forget();
    hasDevice = false;
    liveName = null;
    liveStatus = 'idle';
  }

  if (madeUp) void play();
  else if (viewed) showSnapshot(viewed);

  /** Snapshot view: the stored replies go through the same decoders and formatters as live. */
  function showSnapshot(s: Snapshot) {
    const g = s.gatt;
    const bytes = (h?: string) => (h ? fromHex(h) : undefined);
    const raw = { battery: bytes(g?.battery), status: bytes(g?.status) };
    device = {
      errors: [],
      info: g
        ? {
            modelNumber: g.model,
            softwareRevision: g.firmware,
            manufacturerName: g.manufacturer,
            sensitive: {},
          }
        : undefined,
      model: g?.model ? lookupModel(g.model) : undefined,
      battery: raw.battery ? parseBattery(raw.battery) : undefined,
      status: raw.status ? parseStatus(raw.status) : undefined,
      unknown15c3: bytes(g?.unknown15c3),
    };
    if (!g?.model && s.model) modelFromSerial = s.model;
    liveName = s.name ?? null;
    readRefMs = Date.parse(s.at);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch value, not reactive state
    const got = new Map<string, unknown>();
    infoSections = planFor(s.model ?? undefined).map((sec) => ({
      title: sec.title,
      timeline: sec.timeline,
      note: sec.note,
      rows: sec.items.map((it): InfoRow => {
        const base = { id: it.cmd.id, label: it.label };
        const r = s.raw[it.cmd.id];
        if (r === undefined) return { ...base, value: 'not read', status: 'unsupported' };
        if (typeof r !== 'string')
          return {
            ...base,
            value: r.error,
            detail: r.raw ? `raw ${r.raw}` : undefined,
            status: r.code === 2 ? 'unsupported' : 'error',
          };
        try {
          const v = it.cmd.parse(fromHex(r));
          got.set(it.cmd.id, v);
          return { ...base, ...it.fmt(v), status: 'ok' };
        } catch (e) {
          return {
            ...base,
            value: 'failed to decode',
            detail: (e as Error).message,
            status: 'error',
          };
        }
      }),
    }));
    infoAt = new Date(s.at).toLocaleString();
    if (s.transport === 'usb') {
      usbFirmware = (got.get('R5') as { text: string } | undefined)?.text;
      setUsbBattery(got, !s.holder);
    }
  }

  async function switchMode(m: 'live' | 'replay') {
    if (m === mode) return;
    if (mode === 'replay') await stopReplay();
    else if (liveStatus === 'connected') await disconnect();
    session = undefined;
    device = { errors: [] };
    mode = m;
  }
</script>

<div class="min-h-dvh bg-zinc-950 text-zinc-100 antialiased">
  {#if new URLSearchParams(location.search).has('glyphs')}
    <!-- Dev preview of the device drawings: ?glyphs -->
    <div class="flex flex-wrap gap-8 p-6 text-zinc-300">
      {#each [['iluma', false], ['iluma', true], ['prime', false], ['iluma-i', false], ['one', false], ['duo', false], ['duo', true], ['unknown', false]] as const as [g, out], i (i)}
        <figure class="text-center text-xs text-zinc-500">
          <DeviceGlyph glyph={g} holderOut={out} class="h-40 w-28" />
          <figcaption>{g}{out ? ', holder out' : ''}</figcaption>
        </figure>
      {/each}
    </div>
  {/if}
  {#if mode === 'replay'}
    <div
      class="sticky top-0 z-10 bg-amber-500/90 px-4 py-1.5 text-center text-xs font-medium text-amber-950"
    >
      {#if viewed}
        Snapshot view ·
        {#if menuCount > 1}
          <SnapshotMenu
            tone="amber"
            groups={menuGroups}
            value={sameDevice[viewedIndex]?.href ?? ''}
            older={sameDevice[viewedIndex + 1]?.href ?? ''}
            newer={viewedIndex > 0 ? sameDevice[viewedIndex - 1]!.href : ''}
          />
        {:else}
          {fmtWhen(viewed.at, now)}
        {/if}
        · <a href="./" class="underline underline-offset-2">Exit</a>
      {:else if snapshotAt}
        Snapshot not found in this browser ·
        <a href="./" class="underline underline-offset-2">Exit</a>
      {:else if demoInfo}
        Demo device, made-up values ·
        <a href="./" class="underline underline-offset-2">Exit demo</a>
      {:else}
        Replay mode — no device connected
      {/if}
    </div>
  {:else if liveStatus === 'connected'}
    <div
      class="sticky top-0 z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-emerald-600/90 px-4 py-1.5 text-center text-xs font-medium text-white"
    >
      <span>
        Live — connected{liveName ? ` to ${liveName}` : ''} for {fmt(now - (connectedAt ?? now))} · read-only
      </span>
      {#if menuCount}
        <SnapshotMenu
          tone="live"
          groups={menuGroups}
          placeholder="Earlier snapshots ({menuCount})"
          newTab
        />
      {/if}
      <button class="rounded bg-white/20 px-2 py-0.5 hover:bg-white/30" onclick={disconnect}>
        Disconnect
      </button>
    </div>
  {:else if liveStatus === 'disconnected' && lastRun}
    <div
      class="sticky top-0 z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-red-600/90 px-4 py-1.5 text-center text-xs font-medium text-white"
    >
      <span>
        {lastRun.manual ? 'Disconnected by you' : 'Disconnected by the device'}{lastRun.name
          ? ` (${lastRun.name})`
          : ''} — connected for {fmt(lastRun.ms)}
      </span>
      <button class="rounded bg-white/20 px-2 py-0.5 hover:bg-white/30" onclick={connect}>
        Reconnect
      </button>
    </div>
  {:else if liveStatus === 'connecting'}
    <div
      class="sticky top-0 z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-zinc-800 px-4 py-1.5 text-center text-xs font-medium text-zinc-300"
    >
      <span>Live mode — {liveStatus === 'connecting' ? 'connecting…' : 'not connected'}</span>
      {#if available && liveStatus !== 'connecting'}
        <button
          class="rounded bg-white/10 px-2 py-0.5 hover:bg-white/20"
          onclick={remembered ? connectRemembered : connect}
        >
          {remembered ? `Reconnect${remembered.name ? ` to ${remembered.name}` : ''}` : 'Connect'}
        </button>
      {/if}
    </div>
  {/if}

  <main class="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
    {#if devReplay && !demoInfo}
      <!-- Dev replay only: live/replay switch. -->
      <div class="flex justify-end">
        <div class="flex rounded-lg border border-zinc-800 p-0.5 text-sm" role="tablist">
          {#each [['live', 'Live'], ['replay', 'Replay']] as const as [m, label] (m)}
            <button
              role="tab"
              aria-selected={mode === m}
              class="rounded-md px-3 py-1 {mode === m
                ? 'bg-zinc-700 text-white'
                : 'text-zinc-400 hover:text-zinc-200'}"
              onclick={() => switchMode(m)}
            >
              {label}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    {#if mode === 'live' && liveStatus !== 'connected'}
      <ConnectPanel
        {available}
        status={liveStatus}
        {hasDevice}
        error={liveError}
        onconnect={() => connect('ble')}
        {usbAvailable}
        onusb={() => connect('usb')}
        ondisconnect={disconnect}
        onforget={forget}
        rememberedName={remembered ? (remembered.name ?? '') : null}
        onremembered={connectRemembered}
        bind:remember
        snapshots={snapshotLinks}
      />
    {:else if mode === 'replay' && !demoInfo}
      <ReplayPanel
        fixtures={FIXTURES}
        bind:selected
        bind:speed
        {playing}
        onplay={play}
        onstop={stopReplay}
      />
    {/if}

    {#if mode === 'replay' || liveStatus === 'connected'}
      {#if shownErrors.length}
        <div class="rounded-xl border border-red-900 bg-red-950/50 p-3 text-xs text-red-300">
          {#each shownErrors as err, i (i)}<p>{err}</p>{/each}
        </div>
      {/if}
      {#if disHidden || (disFallback && !onUsb)}
        <p class="text-xs text-zinc-500">
          This browser hides the device information service{modelFromSerial
            ? `; model ${modelFromSerial} taken from the serial number.`
            : '.'}
        </p>
      {/if}

      <OverviewCard
        name={device.model?.name ??
          (modelFromSerial ? lookupModel(modelFromSerial).name : undefined) ??
          liveName ??
          undefined}
        {tested}
        model={modelId}
        {battery}
        {overview}
        {now}
        holderOut={battery?.holderConnected === false &&
          !!modelId &&
          lookupModel(modelId).capabilities.includes('holder')}
        canRead={mode === 'live' && liveStatus === 'connected'}
        busy={infoBusy}
        onrefresh={refreshAll}
      >
        {#snippet status()}<ActivityLine activity={scan.activity} inline />{/snippet}
      </OverviewCard>

      <div class="grid gap-4 {onUsb ? 'md:grid-cols-2' : 'md:grid-cols-3'}">
        <DeviceCard
          state={deviceShown}
          source={onUsb ? 'USB · serial, R5' : disFallback ? 'serial, R5 (no DIS here)' : undefined}
        />
        <BatteryCard
          {battery}
          history={batteryHistory}
          noHolder={!!modelId && !lookupModel(modelId).capabilities.includes('holder')}
        />
        {#if !onUsb}
          <!-- Bluetooth-only notification (ecdfa4c0); no USB register is known for it. -->
          <StatusCard status={device.status} unknown15c3={device.unknown15c3} {modelNumber} />
        {/if}
      </div>

      {#snippet viewToggle()}
        <div class="flex h-8 rounded-lg bg-zinc-950 p-0.5 text-xs font-medium" role="tablist">
          {#each [['metadata', 'Metadata'], ['faults', 'System faults'], ['log', 'Raw event log']] as const as [t, label] (t)}
            <button
              role="tab"
              aria-selected={tab === t}
              class="rounded-md px-2.5 whitespace-nowrap {tab === t
                ? 'bg-zinc-700 text-white'
                : 'text-zinc-400 hover:text-zinc-200'}"
              onclick={() => (tab = t)}
            >
              {label}{t === 'log' && log.length
                ? ` (${log.length})`
                : t === 'faults' && faultCount
                  ? ` (${faultCount}${logsFull ? '' : '+'})`
                  : ''}
            </button>
          {/each}
        </div>
      {/snippet}

      {#if tab === 'faults'}
        <FullLogCard
          logs={fullLogs}
          full={logsFull}
          page={PAGE_LOG}
          busy={logBusy}
          canRead={mode === 'live' && liveStatus === 'connected' && !infoBusy}
          onmore={() => readLogs(PAGE_LOG)}
          onall={() => readLogs(LOG_MAX_ENTRIES)}
          head={viewToggle}
        />
      {:else if tab === 'metadata'}
        <DeviceInfoCard
          busy={infoBusy}
          sections={infoSections}
          commandCount={INFO_COMMANDS.length}
          at={infoAt}
          head={viewToggle}
        />
      {:else}
        <RawLog
          entries={log}
          events={scan.events}
          label={mode === 'replay' ? selected : 'live'}
          onclear={() => (log = [])}
          head={viewToggle}
        />
      {/if}

      {#if historyRows.length && (remember || demoInfo)}
        <HistoryCard
          rows={historyRows}
          {now}
          current={viewed?.at}
          newTab={mode === 'live'}
          puffsNote={modelId && DUO_MODELS.includes(modelId)
            ? 'Puffs unconfirmed on IQOS 3 DUO.'
            : undefined}
        />
      {/if}
    {/if}

    <footer class="pb-6 text-center text-xs text-zinc-600">
      <a
        href="https://github.com/mihneaz/iqos-lab"
        target="_blank"
        rel="noopener"
        class="underline decoration-dotted underline-offset-2 hover:text-zinc-400"
      >
        Source on GitHub
      </a>
      · Not affiliated with or endorsed by Philip Morris International.
    </footer>
  </main>
</div>
{#if confirmReq}
  <ConfirmWrite request={confirmReq} onanswer={answer} />
{/if}
