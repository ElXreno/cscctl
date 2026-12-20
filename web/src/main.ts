import "./style.css";
import { AdbClient, isWebUsbSupported } from "./adb.ts";
import {
  type ADBStatus,
  CSC_DIRECTORY,
  type DeviceInfo,
  buildPlan,
  maskValue,
  redactLogText,
  validCSC,
} from "./protocol.ts";
import { type LogFn, ModemClient, isWebSerialSupported } from "./serial.ts";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`missing element #${id}`);
  }
  return el as T;
}

interface LogEntry {
  time: string;
  direction: "tx" | "rx" | "info" | "err";
  message: string;
}

const state: {
  adb: AdbClient | null;
  adbStatus: ADBStatus | null;
  availableCSCs: string[];
  modem: ModemClient | null;
  deviceInfo: DeviceInfo | null;
  showSecrets: boolean;
  targetCSC: string;
  busy: boolean;
  logs: LogEntry[];
} = {
  adb: null,
  adbStatus: null,
  availableCSCs: [],
  modem: null,
  deviceInfo: null,
  showSecrets: false,
  targetCSC: "",
  busy: false,
  logs: [],
};

const el = {
  browserWarning: byId<HTMLDivElement>("browser-warning"),
  setupGuide: byId<HTMLElement>("setup-guide"),
  btnSetupToggle: byId<HTMLButtonElement>("btn-setup-toggle"),

  adbDot: byId<HTMLSpanElement>("adb-dot"),
  adbStatusText: byId<HTMLSpanElement>("adb-status-text"),
  btnAdbConnect: byId<HTMLButtonElement>("btn-adb-connect"),
  btnAdbAll: byId<HTMLButtonElement>("btn-adb-all"),
  adbFallbackRow: byId<HTMLDivElement>("adb-fallback-row"),
  btnAdbRefresh: byId<HTMLButtonElement>("btn-adb-refresh"),
  btnAdbTestMenu: byId<HTMLButtonElement>("btn-adb-testmenu"),
  btnAdbDisconnect: byId<HTMLButtonElement>("btn-adb-disconnect"),
  adbMessage: byId<HTMLDivElement>("adb-message"),
  adbDiagnostics: byId<HTMLDivElement>("adb-diagnostics"),
  diagAtCmd: byId<HTMLSpanElement>("diag-atcmd"),
  diagAutoBlocker: byId<HTMLSpanElement>("diag-autoblocker"),
  diagCscCount: byId<HTMLSpanElement>("diag-csccount"),
  diagBcService: byId<HTMLSpanElement>("diag-bcservice"),

  modemDot: byId<HTMLSpanElement>("modem-dot"),
  modemStatusText: byId<HTMLSpanElement>("modem-status-text"),
  btnModemConnect: byId<HTMLButtonElement>("btn-modem-connect"),
  btnModemAll: byId<HTMLButtonElement>("btn-modem-all"),
  modemFallbackRow: byId<HTMLDivElement>("modem-fallback-row"),
  btnModemReread: byId<HTMLButtonElement>("btn-modem-reread"),
  btnModemDisconnect: byId<HTMLButtonElement>("btn-modem-disconnect"),
  modemMessage: byId<HTMLDivElement>("modem-message"),
  deviceInfo: byId<HTMLDListElement>("device-info"),
  infoModel: byId<HTMLElement>("info-model"),
  infoCsc: byId<HTMLElement>("info-csc"),
  infoOmc: byId<HTMLElement>("info-omc"),
  infoIds: byId<HTMLSpanElement>("info-ids"),
  infoSw: byId<HTMLElement>("info-sw"),
  btnToggleIds: byId<HTMLButtonElement>("btn-toggle-ids"),

  stepChange: byId<HTMLElement>("step-change"),
  cscPickerLabel: byId<HTMLLabelElement>("csc-picker-label"),
  cscSelect: byId<HTMLSelectElement>("csc-select"),
  cscInput: byId<HTMLInputElement>("csc-input"),
  cscHint: byId<HTMLSpanElement>("csc-hint"),
  recommendedWrap: byId<HTMLDivElement>("recommended-wrap"),
  recommendedChips: byId<HTMLDivElement>("recommended-chips"),
  chkReboot: byId<HTMLInputElement>("chk-reboot"),
  btnPreview: byId<HTMLButtonElement>("btn-preview"),
  planPreview: byId<HTMLPreElement>("plan-preview"),
  btnApply: byId<HTMLButtonElement>("btn-apply"),
  applyProgress: byId<HTMLSpanElement>("apply-progress"),
  changeMessage: byId<HTMLDivElement>("change-message"),

  logCard: byId<HTMLDetailsElement>("log-card"),
  logCount: byId<HTMLSpanElement>("log-count"),
  logOutput: byId<HTMLPreElement>("log-output"),
  btnCopyLog: byId<HTMLButtonElement>("btn-copy-log"),
  btnClearLog: byId<HTMLButtonElement>("btn-clear-log"),

  confirmDialog: byId<HTMLDialogElement>("confirm-dialog"),
  confirmSummary: byId<HTMLParagraphElement>("confirm-summary"),
  confirmExtra: byId<HTMLParagraphElement>("confirm-extra"),
  btnConfirmCancel: byId<HTMLButtonElement>("btn-confirm-cancel"),
  btnConfirmOk: byId<HTMLButtonElement>("btn-confirm-ok"),
};

function setSetupOpen(open: boolean): void {
  el.setupGuide.classList.toggle("is-open", open);
  el.btnSetupToggle.setAttribute("aria-expanded", String(open));
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function isUserCancelled(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "NotFoundError") {
    return true;
  }
  if (err instanceof Error && err.message === "no ADB device selected") {
    return true;
  }
  return false;
}

function showMsg(
  target: HTMLDivElement,
  kind: "err" | "ok" | "info" | "warn",
  message: string,
): void {
  target.className = `msg msg-${kind}`;
  target.textContent = message;
}

function hideMsg(target: HTMLDivElement): void {
  target.className = "msg hidden";
  target.textContent = "";
}

function setDot(
  dot: HTMLSpanElement,
  kind: "idle" | "ok" | "warn" | "err" | "busy",
): void {
  dot.className = `dot dot-${kind}`;
}

function setDiag(
  item: HTMLSpanElement,
  dotKind: "idle" | "ok" | "warn" | "err",
  text: string,
): void {
  const dot = item.querySelector<HTMLSpanElement>(".dot");
  const label = item.querySelector<HTMLSpanElement>("span:last-child");
  if (dot) {
    dot.className = `dot dot-${dotKind}`;
  }
  if (label) {
    label.textContent = text;
  }
}

const appendLog: LogFn = (direction, message) => {
  const time = new Date().toTimeString().slice(0, 8);
  state.logs.push({ time, direction, message });
  renderLogs();
};

function renderLogs(): void {
  el.logCount.textContent = `(${state.logs.length})`;
  el.logOutput.textContent = "";
  for (const entry of state.logs) {
    const line = document.createElement("div");
    line.className = `log-${entry.direction}`;
    const prefix = entry.direction.toUpperCase().padEnd(4, " ");
    line.textContent = `[${entry.time}] ${prefix} ${entry.message}`;
    el.logOutput.appendChild(line);
  }
  el.logOutput.scrollTop = el.logOutput.scrollHeight;
}

function renderAdb(): void {
  const connected = state.adb !== null;
  el.btnAdbConnect.classList.toggle("hidden", connected);
  el.adbFallbackRow.classList.toggle("hidden", connected);
  el.btnAdbRefresh.classList.toggle("hidden", !connected);
  el.btnAdbTestMenu.classList.toggle("hidden", !connected);
  el.btnAdbDisconnect.classList.toggle("hidden", !connected);
  el.adbDiagnostics.classList.toggle("hidden", !connected);

  if (!connected) {
    setDot(el.adbDot, "idle");
    el.adbStatusText.textContent =
      "Not connected - lists bundled CSCs and checks phone settings";
    return;
  }

  setDot(el.adbDot, "ok");
  el.adbStatusText.textContent = `Connected (${state.adb?.deviceName ?? "ADB"})`;

  const st = state.adbStatus;
  if (!st || st.blockATCmd === "") {
    setDiag(el.diagAtCmd, "idle", "3GPP AT: n/a");
  } else if (st.blockATCmd === "0") {
    setDiag(el.diagAtCmd, "ok", "3GPP AT: enabled");
  } else {
    setDiag(el.diagAtCmd, "warn", "3GPP AT: disabled (enable & reboot)");
  }

  if (!st || st.autoBlocker === "") {
    setDiag(el.diagAutoBlocker, "idle", "Auto Blocker: n/a");
  } else if (st.autoBlocker === "0") {
    setDiag(el.diagAutoBlocker, "ok", "Auto Blocker: off");
  } else {
    setDiag(el.diagAutoBlocker, "err", "Auto Blocker: on");
  }

  if (state.availableCSCs.length > 0) {
    setDiag(el.diagCscCount, "ok", `${state.availableCSCs.length} bundled CSCs`);
  } else {
    setDiag(el.diagCscCount, "warn", "CSC list not found");
  }

  if (st?.bcServiceFrozen) {
    el.diagBcService.classList.remove("hidden");
    setDiag(el.diagBcService, "warn", "BCService: frozen (replug USB)");
  } else {
    el.diagBcService.classList.add("hidden");
  }
}

function renderDeviceInfo(): void {
  const connected = state.modem !== null;
  el.btnModemConnect.classList.toggle("hidden", connected);
  el.modemFallbackRow.classList.toggle("hidden", connected);
  el.btnModemReread.classList.toggle("hidden", !connected);
  el.btnModemDisconnect.classList.toggle("hidden", !connected);

  if (!connected) {
    setDot(el.modemDot, "idle");
    el.modemStatusText.textContent =
      "Not connected - Samsung USB serial port (VID 04E8)";
    el.deviceInfo.classList.add("hidden");
    return;
  }

  setDot(el.modemDot, state.deviceInfo ? "ok" : "warn");
  el.modemStatusText.textContent = `Connected (${state.modem?.getLabel() ?? "Modem"})`;

  const info = state.deviceInfo;
  if (!info) {
    el.deviceInfo.classList.add("hidden");
    return;
  }

  el.deviceInfo.classList.remove("hidden");
  el.infoModel.textContent = info.model || "-";
  el.infoOmc.textContent = info.omcCode || "-";
  el.infoSw.textContent = info.swVer || "-";

  const meta = CSC_DIRECTORY[info.csc];
  el.infoCsc.textContent = meta
    ? `${info.csc} (${meta.region})`
    : info.csc || "-";

  const serialStr = state.showSecrets
    ? info.serial || "-"
    : maskValue(info.serial);
  const imeiStr = state.showSecrets ? info.imei || "-" : maskValue(info.imei);
  el.infoIds.textContent = `${serialStr} / ${imeiStr}`;
  el.btnToggleIds.textContent = state.showSecrets ? "Hide" : "Show";
}

function formatCSCOption(code: string, currentCSC: string): string {
  const meta = CSC_DIRECTORY[code];
  const parts = [code];
  if (meta) {
    parts.push(meta.region);
  }
  const flags: string[] = [];
  if (meta?.callRecording) {
    flags.push("call recording");
  }
  if (code === currentCSC) {
    flags.push("current");
  }
  const base = parts.join(" - ");
  return flags.length > 0 ? `${base} (${flags.join(", ")})` : base;
}

function renderCSCPicker(): void {
  const modemReady = state.modem !== null;
  const hasList = state.availableCSCs.length > 0;
  const currentCSC = state.deviceInfo?.csc ?? "";

  el.stepChange.classList.toggle("section-disabled", !modemReady);
  el.cscSelect.classList.toggle("hidden", !hasList);
  el.cscSelect.disabled = !modemReady || state.busy;
  el.cscInput.disabled = !modemReady || state.busy;
  el.chkReboot.disabled = !modemReady || state.busy;

  if (hasList) {
    el.cscPickerLabel.htmlFor = "csc-select";
    el.cscPickerLabel.textContent = `Target CSC (${state.availableCSCs.length} available on phone)`;
    el.cscSelect.textContent = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select a CSC...";
    el.cscSelect.appendChild(placeholder);
    for (const code of state.availableCSCs) {
      const opt = document.createElement("option");
      opt.value = code;
      opt.textContent = formatCSCOption(code, currentCSC);
      if (code === state.targetCSC) {
        opt.selected = true;
      }
      el.cscSelect.appendChild(opt);
    }
  } else {
    el.cscPickerLabel.htmlFor = "csc-input";
    el.cscPickerLabel.textContent = "Target CSC (3-letter code)";
  }

  const recommended = state.availableCSCs.filter(
    (code) => CSC_DIRECTORY[code]?.callRecording,
  );
  el.recommendedWrap.classList.toggle("hidden", recommended.length === 0);
  el.recommendedChips.textContent = "";
  for (const code of recommended) {
    const meta = CSC_DIRECTORY[code];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "quick-btn" + (state.targetCSC === code ? " active" : "");
    btn.textContent = code;
    btn.title = meta ? `${code} - ${meta.region}` : code;
    btn.disabled = !modemReady || state.busy;
    btn.addEventListener("click", () => selectTargetCSC(code));
    el.recommendedChips.appendChild(btn);
  }

  const code = state.targetCSC;
  const isValid = validCSC(code);
  const isSame = isValid && currentCSC !== "" && code === currentCSC;
  const inDeviceList = !hasList || state.availableCSCs.includes(code);

  el.cscHint.className = "hint";
  if (!code) {
    el.cscHint.textContent = "";
  } else if (!isValid) {
    el.cscHint.textContent = "3 uppercase letters (e.g. XXV, INS)";
    el.cscHint.classList.add("hint-warn");
  } else if (isSame) {
    el.cscHint.textContent = `Already on ${code}`;
  } else if (!inDeviceList) {
    el.cscHint.textContent = "Not in device's bundled CSC list";
    el.cscHint.classList.add("hint-warn");
  } else {
    const meta = CSC_DIRECTORY[code];
    if (meta?.callRecording) {
      el.cscHint.textContent = `${meta.region} (call recording)`;
    } else if (meta) {
      el.cscHint.textContent = meta.region;
    } else {
      el.cscHint.textContent = "";
    }
  }

  el.btnPreview.disabled = !modemReady || !isValid || state.busy;
  el.btnApply.disabled = !modemReady || !isValid || isSame || state.busy;
  if (isValid && currentCSC && !isSame) {
    el.btnApply.textContent = `Change CSC (${currentCSC} -> ${code})`;
  } else if (isValid) {
    el.btnApply.textContent = `Change CSC to ${code}`;
  } else {
    el.btnApply.textContent = "Change CSC";
  }

  if (!el.planPreview.classList.contains("hidden") && isValid) {
    el.planPreview.textContent = buildPlan(code, el.chkReboot.checked).join("\n");
  }
}

function selectTargetCSC(code: string): void {
  state.targetCSC = code;
  el.cscInput.value = code;
  hideMsg(el.changeMessage);
  renderCSCPicker();
}

function setBusy(busy: boolean): void {
  state.busy = busy;
  el.btnAdbConnect.disabled = busy;
  el.btnAdbAll.disabled = busy;
  el.btnAdbRefresh.disabled = busy;
  el.btnAdbTestMenu.disabled = busy;
  el.btnAdbDisconnect.disabled = busy;
  el.btnModemConnect.disabled = busy;
  el.btnModemAll.disabled = busy;
  el.btnModemReread.disabled = busy;
  el.btnModemDisconnect.disabled = busy;
  renderCSCPicker();
}

async function refreshAdbData(): Promise<void> {
  if (!state.adb) {
    return;
  }
  const [status, cscs] = await Promise.all([
    state.adb.readStatus(),
    state.adb.availableCSCs(),
  ]);
  state.adbStatus = status;
  state.availableCSCs = cscs;
  renderAdb();
  renderCSCPicker();
}

async function handleAdbConnect(allDevices: boolean): Promise<void> {
  hideMsg(el.adbMessage);
  setBusy(true);
  setDot(el.adbDot, "busy");
  el.adbStatusText.textContent = "Connecting...";
  try {
    let connectedClient: AdbClient | null = null;
    const client = await AdbClient.connect(
      allDevices,
      () => {
        el.adbStatusText.textContent = "Waiting for USB debugging prompt...";
        showMsg(
          el.adbMessage,
          "info",
          "Tap Allow on the 'Allow USB debugging?' dialog on your phone.",
        );
      },
      () => {
        if (!connectedClient || state.adb !== connectedClient) {
          return;
        }
        const lost = connectedClient;
        state.adb = null;
        state.adbStatus = null;
        state.availableCSCs = [];
        void lost.close();
        appendLog("info", "ADB device disconnected");
        showMsg(el.adbMessage, "warn", "ADB device was disconnected.");
        renderAdb();
        renderCSCPicker();
      },
    );
    connectedClient = client;
    state.adb = client;
    appendLog("info", `ADB connected (${client.deviceName})`);
    hideMsg(el.adbMessage);
    await refreshAdbData();
  } catch (err) {
    if (!isUserCancelled(err)) {
      const msg = formatError(err);
      appendLog("err", `ADB: ${msg}`);
      showMsg(el.adbMessage, "err", msg);
    }
    state.adb = null;
    state.adbStatus = null;
    state.availableCSCs = [];
  } finally {
    setBusy(false);
    renderAdb();
    renderCSCPicker();
  }
}

async function handleAdbDisconnect(): Promise<void> {
  const client = state.adb;
  state.adb = null;
  state.adbStatus = null;
  state.availableCSCs = [];
  if (client) {
    await client.close();
    appendLog("info", "ADB disconnected");
  }
  hideMsg(el.adbMessage);
  renderAdb();
  renderCSCPicker();
}

async function handleOpenTestMenu(): Promise<void> {
  if (!state.adb) {
    return;
  }
  hideMsg(el.adbMessage);
  setBusy(true);
  try {
    await state.adb.openTestMenu();
    appendLog("info", "Opened *#0*# test menu via ADB");
    showMsg(el.adbMessage, "ok", "Test menu (*#0*#) is open on the phone.");
  } catch (err) {
    const msg = formatError(err);
    appendLog("err", `Open *#0*#: ${msg}`);
    showMsg(el.adbMessage, "err", msg);
  } finally {
    setBusy(false);
  }
}

async function readModemInfo(): Promise<void> {
  if (!state.modem) {
    return;
  }
  hideMsg(el.modemMessage);
  setDot(el.modemDot, "busy");
  el.modemStatusText.textContent = "Reading device info...";
  try {
    state.deviceInfo = await state.modem.readInfo();
  } catch (err) {
    state.deviceInfo = null;
    let msg = formatError(err);
    if (msg.includes("timeout") && state.adbStatus?.bcServiceFrozen) {
      msg += " - com.sec.bcservice is frozen by Android; unplug and replug the USB cable and try again";
    }
    appendLog("err", msg);
    showMsg(el.modemMessage, "err", msg);
    el.logCard.open = true;
  }
  renderDeviceInfo();
  renderCSCPicker();
}

async function handleModemConnect(allPorts: boolean): Promise<void> {
  hideMsg(el.modemMessage);
  hideMsg(el.changeMessage);
  setBusy(true);
  setDot(el.modemDot, "busy");
  el.modemStatusText.textContent = "Opening serial port...";
  try {
    let connectedClient: ModemClient | null = null;
    const client = await ModemClient.connect(allPorts, appendLog, () => {
      if (!connectedClient || state.modem !== connectedClient) {
        return;
      }
      const lost = connectedClient;
      state.modem = null;
      state.deviceInfo = null;
      if (el.confirmDialog.open) {
        el.confirmDialog.close();
      }
      void lost.close();
      appendLog("info", "Modem port disconnected");
      showMsg(el.modemMessage, "warn", "Modem port was disconnected.");
      renderDeviceInfo();
      renderCSCPicker();
    });
    connectedClient = client;
    state.modem = client;
    appendLog("info", `Modem connected (${client.getLabel()})`);
    await readModemInfo();
  } catch (err) {
    if (!isUserCancelled(err)) {
      const msg = formatError(err);
      appendLog("err", `Modem: ${msg}`);
      showMsg(el.modemMessage, "err", msg);
    }
    state.modem = null;
    state.deviceInfo = null;
  } finally {
    setBusy(false);
    renderDeviceInfo();
    renderCSCPicker();
  }
}

async function handleModemDisconnect(): Promise<void> {
  const client = state.modem;
  state.modem = null;
  state.deviceInfo = null;
  if (client) {
    await client.close();
    appendLog("info", "Modem disconnected");
  }
  hideMsg(el.modemMessage);
  hideMsg(el.changeMessage);
  renderDeviceInfo();
  renderCSCPicker();
}

function openConfirmDialog(): void {
  const target = state.targetCSC;
  if (!validCSC(target) || !state.modem) {
    return;
  }
  const current = state.deviceInfo?.csc || "?";
  const model = state.deviceInfo?.model || "connected device";
  const meta = CSC_DIRECTORY[target];
  const targetDesc = meta ? `${target} (${meta.region})` : target;
  el.confirmSummary.textContent = `Change active CSC from ${current} to ${targetDesc} on ${model}?`;

  const warnings: string[] = [];
  if (state.availableCSCs.length === 0) {
    warnings.push(
      "ADB is not connected, so cscctl could not verify whether this CSC is bundled in your firmware.",
    );
  } else if (!state.availableCSCs.includes(target)) {
    warnings.push(
      `${target} was not found in the device's bundled CSC list.`,
    );
  }
  if (warnings.length > 0) {
    el.confirmExtra.textContent = warnings.join(" ");
    el.confirmExtra.classList.remove("hidden");
  } else {
    el.confirmExtra.classList.add("hidden");
  }
  el.confirmDialog.showModal();
}

async function runChangeCSC(): Promise<void> {
  if (!state.modem) {
    return;
  }
  const target = state.targetCSC;
  const doReboot = el.chkReboot.checked;
  hideMsg(el.changeMessage);
  el.logCard.open = true;
  setBusy(true);
  el.applyProgress.classList.remove("hidden");

  try {
    await state.modem.setCSC(target, (cmd, step, total) => {
      el.applyProgress.textContent = `${step}/${total} ${cmd}`;
    });
    appendLog("info", `CSC set to ${target}`);
    if (doReboot) {
      el.applyProgress.textContent = "Rebooting...";
      try {
        await state.modem.reboot();
        showMsg(
          el.changeMessage,
          "ok",
          `CSC set to ${target} and reboot sent. Reconnect the modem after restart to confirm.`,
        );
      } catch (rebootErr) {
        const msg = formatError(rebootErr);
        appendLog("info", `Reboot note: ${msg}`);
        showMsg(
          el.changeMessage,
          "warn",
          `CSC set to ${target}, but auto-reboot did not confirm (${msg}). Reboot manually.`,
        );
      }
      const closing = state.modem;
      state.modem = null;
      state.deviceInfo = null;
      await closing.close();
      renderDeviceInfo();
    } else {
      showMsg(
        el.changeMessage,
        "ok",
        `CSC set to ${target}. Reboot your phone manually to apply it.`,
      );
    }
  } catch (err) {
    const msg = formatError(err);
    appendLog("err", msg);
    showMsg(el.changeMessage, "err", msg);
  } finally {
    el.applyProgress.classList.add("hidden");
    el.applyProgress.textContent = "";
    setBusy(false);
    renderCSCPicker();
  }
}

function checkBrowserSupport(): void {
  const hasSerial = isWebSerialSupported();
  const hasUsb = isWebUsbSupported();
  if (hasSerial && hasUsb) {
    return;
  }
  const missing: string[] = [];
  if (!hasSerial) {
    missing.push("Web Serial");
  }
  if (!hasUsb) {
    missing.push("WebUSB");
  }
  el.browserWarning.textContent = `This browser lacks ${missing.join(" and ")}. Use desktop Chrome, Edge, or Brave, or grab the CLI binary on GitHub.`;
  el.browserWarning.classList.remove("hidden");
  if (!hasSerial) {
    el.btnModemConnect.disabled = true;
    el.btnModemAll.disabled = true;
  }
  if (!hasUsb) {
    el.btnAdbConnect.disabled = true;
    el.btnAdbAll.disabled = true;
  }
}

el.btnSetupToggle.addEventListener("click", () => {
  setSetupOpen(!el.setupGuide.classList.contains("is-open"));
});

el.btnAdbConnect.addEventListener("click", () => void handleAdbConnect(false));
el.btnAdbAll.addEventListener("click", () => void handleAdbConnect(true));
el.btnAdbRefresh.addEventListener("click", () => {
  setBusy(true);
  void refreshAdbData()
    .catch((err) => showMsg(el.adbMessage, "err", formatError(err)))
    .finally(() => setBusy(false));
});
el.btnAdbTestMenu.addEventListener("click", () => void handleOpenTestMenu());
el.btnAdbDisconnect.addEventListener("click", () => void handleAdbDisconnect());

el.btnModemConnect.addEventListener(
  "click",
  () => void handleModemConnect(false),
);
el.btnModemAll.addEventListener("click", () => void handleModemConnect(true));
el.btnModemReread.addEventListener("click", () => {
  setBusy(true);
  void readModemInfo().finally(() => setBusy(false));
});
el.btnModemDisconnect.addEventListener(
  "click",
  () => void handleModemDisconnect(),
);

el.btnToggleIds.addEventListener("click", () => {
  state.showSecrets = !state.showSecrets;
  renderDeviceInfo();
});

el.cscSelect.addEventListener("change", () => {
  selectTargetCSC(el.cscSelect.value);
});

el.cscInput.addEventListener("input", () => {
  const cleaned = el.cscInput.value
    .toUpperCase()
    .replace(/[^A-Z]/g, "")
    .slice(0, 3);
  el.cscInput.value = cleaned;
  state.targetCSC = cleaned;
  hideMsg(el.changeMessage);
  renderCSCPicker();
});

el.chkReboot.addEventListener("change", () => renderCSCPicker());

el.btnPreview.addEventListener("click", () => {
  const hidden = el.planPreview.classList.toggle("hidden");
  el.btnPreview.textContent = hidden ? "Show AT commands" : "Hide AT commands";
  if (!hidden && validCSC(state.targetCSC)) {
    el.planPreview.textContent = buildPlan(
      state.targetCSC,
      el.chkReboot.checked,
    ).join("\n");
  }
});

el.btnApply.addEventListener("click", () => openConfirmDialog());
el.btnConfirmCancel.addEventListener("click", () => el.confirmDialog.close());
el.btnConfirmOk.addEventListener("click", () => {
  el.confirmDialog.close();
  void runChangeCSC();
});

el.btnCopyLog.addEventListener("click", () => {
  const raw = state.logs
    .map(
      (e) =>
        `[${e.time}] ${e.direction.toUpperCase().padEnd(4, " ")} ${e.message}`,
    )
    .join("\n");
  const redacted = redactLogText(raw, state.deviceInfo);
  void navigator.clipboard.writeText(redacted).then(() => {
    const prev = el.btnCopyLog.textContent;
    el.btnCopyLog.textContent = "Copied";
    setTimeout(() => {
      el.btnCopyLog.textContent = prev;
    }, 1500);
  });
});

el.btnClearLog.addEventListener("click", () => {
  state.logs = [];
  renderLogs();
});

checkBrowserSupport();
renderAdb();
renderDeviceInfo();
renderCSCPicker();
renderLogs();
