import {
  type ATResponse,
  type DeviceInfo,
  SAMSUNG_VID_NUM,
  SPEC,
  classifyResponseError,
  parseInfo,
  splitLines,
  terminated,
  validCSC,
} from "./protocol.ts";

export type LogFn = (direction: "tx" | "rx" | "info" | "err", message: string) => void;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export class ModemClient {
  private readonly port: SerialPort;
  private readonly log: LogFn;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private readLoopDone: Promise<void> | null = null;
  private buffer = "";
  private notifyData: (() => void) | null = null;
  private closed = false;
  private readError: Error | null = null;
  private readonly onDisconnect?: () => void;
  private disconnectFired = false;
  private readonly handlePortDisconnect = (e: Event): void => {
    if (!e.target || e.target === this.port) {
      this.fireDisconnect();
    }
  };

  private constructor(port: SerialPort, log: LogFn, onDisconnect?: () => void) {
    this.port = port;
    this.log = log;
    this.onDisconnect = onDisconnect;
  }

  static async connect(
    allPorts: boolean,
    log: LogFn,
    onDisconnect?: () => void,
  ): Promise<ModemClient> {
    if (!isWebSerialSupported()) {
      throw new Error("Web Serial API is not supported in this browser");
    }
    const options: SerialPortRequestOptions = allPorts
      ? {}
      : { filters: [{ usbVendorId: SAMSUNG_VID_NUM }] };
    const port = await navigator.serial.requestPort(options);
    const client = new ModemClient(port, log, onDisconnect);
    await client.open();
    return client;
  }

  private fireDisconnect(): void {
    if (this.closed || this.disconnectFired) {
      return;
    }
    this.disconnectFired = true;
    this.onDisconnect?.();
  }

  getLabel(): string {
    const info = this.port.getInfo();
    if (info.usbVendorId !== undefined && info.usbProductId !== undefined) {
      const vid = info.usbVendorId.toString(16).padStart(4, "0").toUpperCase();
      const pid = info.usbProductId.toString(16).padStart(4, "0").toUpperCase();
      return `USB ${vid}:${pid}`;
    }
    return "Serial port";
  }

  private async open(): Promise<void> {
    await this.port.open({
      baudRate: SPEC.baudRate,
      dataBits: 8,
      parity: "none",
      stopBits: 1,
    });
    try {
      await this.port.setSignals({
        dataTerminalReady: true,
        requestToSend: true,
      });
    } catch {
      this.log("info", "port driver ignored DTR/RTS signal setup");
    }
    if (!this.port.readable || !this.port.writable) {
      await this.port.close();
      throw new Error("serial port has no readable/writable streams");
    }
    this.port.addEventListener("disconnect", this.handlePortDisconnect);
    navigator.serial?.addEventListener("disconnect", this.handlePortDisconnect);
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this.readLoopDone = this.pumpReads();
    await sleep(250);
    const startup = splitLines(this.buffer);
    if (startup.length > 0) {
      this.log("info", `startup: ${startup.join(" | ")}`);
      this.buffer = "";
    }
  }

  private async pumpReads(): Promise<void> {
    if (!this.reader) {
      return;
    }
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) {
          break;
        }
        if (value && value.length > 0) {
          this.buffer += this.decoder.decode(value, { stream: true });
          const cb = this.notifyData;
          this.notifyData = null;
          cb?.();
        }
      }
    } catch (err) {
      if (!this.closed) {
        this.readError = err instanceof Error ? err : new Error(String(err));
        const cb = this.notifyData;
        this.notifyData = null;
        cb?.();
        this.fireDisconnect();
      }
    } finally {
      if (!this.closed) {
        this.fireDisconnect();
      }
    }
  }

  private currentReadError(): Error | null {
    return this.readError;
  }

  async send(
    command: string,
    timeoutMs = SPEC.commandTimeoutMs,
  ): Promise<{ response: ATResponse; error: Error | null }> {
    if (this.closed || !this.writer) {
      throw new Error("modem connection is closed");
    }
    this.buffer = "";
    this.readError = null;
    this.log("tx", command);
    await this.writer.write(this.encoder.encode(command + "\r"));

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const check = terminated(this.buffer);
      if (check.done) {
        const raw = this.buffer;
        const lines = splitLines(raw);
        this.log("rx", lines.join(" | "));
        return {
          response: { command, lines, raw, ok: check.ok },
          error: null,
        };
      }
      const readErr = this.currentReadError();
      if (readErr) {
        const raw = this.buffer;
        const lines = splitLines(raw);
        if (lines.length > 0) {
          this.log("rx", lines.join(" | "));
        }
        return {
          response: { command, lines, raw, ok: false },
          error: new Error(`read after "${command}": ${readErr.message}`),
        };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        break;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.notifyData === onData) {
            this.notifyData = null;
          }
          resolve();
        }, Math.min(remaining, 250));
        const onData = () => {
          clearTimeout(timer);
          resolve();
        };
        this.notifyData = onData;
      });
    }

    const raw = this.buffer;
    const lines = splitLines(raw);
    this.log("rx", lines.length > 0 ? lines.join(" | ") : "(no response)");
    return {
      response: { command, lines, raw, ok: false },
      error: new Error(`timeout waiting for response to "${command}"`),
    };
  }

  async readInfo(): Promise<DeviceInfo> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { response, error } = await this.send("AT+DEVCONINFO");
      try {
        return parseInfo(response.raw);
      } catch (parseErr) {
        const isStartupBanner =
          attempt === 0 &&
          error !== null &&
          classifyResponseError(response.raw).error === null &&
          response.lines.every(
            (line) =>
              line === "BOOTING COMPLETED" ||
              line === "+USB READY" ||
              line === "AT+DEVCONINFO",
          );
        if (isStartupBanner) {
          this.log("info", "modem still initializing, retrying AT+DEVCONINFO");
          await sleep(300);
          continue;
        }
        if (error && response.lines.length === 0) {
          throw error;
        }
        throw parseErr;
      }
    }
    throw new Error("failed to read device info");
  }

  async setCSC(
    csc: string,
    onStep?: (step: string, index: number, total: number) => void,
  ): Promise<void> {
    const code = csc.trim().toUpperCase();
    if (!validCSC(code)) {
      throw new Error(`invalid CSC "${code}" (must be 3 uppercase letters)`);
    }
    const total = SPEC.unlockSequence.length + 1;
    for (let i = 0; i < SPEC.unlockSequence.length; i++) {
      const cmd = SPEC.unlockSequence[i];
      onStep?.(cmd, i + 1, total);
      const { error } = await this.send(cmd);
      if (error) {
        this.log("info", `${cmd}: ${error.message}`);
      }
      await sleep(SPEC.commandPauseMs);
    }

    let reason: string | null = null;
    let hasSpecific = false;
    const candidates = [`AT+PRECONFG=2,${code}`, `AT+PRECONF=2,${code}`];
    for (const cmd of candidates) {
      onStep?.(cmd, total, total);
      const { response, error } = await this.send(cmd);
      if (!error && response.ok) {
        return;
      }
      const classified = classifyResponseError(response.raw);
      if (classified.error !== null) {
        if (classified.specific) {
          reason = classified.error;
          hasSpecific = true;
        } else if (!hasSpecific && reason === null) {
          reason = classified.error;
        }
      }
      await sleep(SPEC.commandPauseMs);
    }

    if (reason !== null) {
      throw new Error(
        `device did not accept CSC ${code} (tried PRECONFG and PRECONF): ${reason}`,
      );
    }
    throw new Error(
      `device did not accept CSC ${code} (tried PRECONFG and PRECONF)`,
    );
  }

  async reboot(): Promise<void> {
    const sw = await this.send("AT+SWATD=0");
    if (sw.error) {
      this.log("info", `AT+SWATD=0: ${sw.error.message}`);
    }
    await sleep(SPEC.commandPauseMs);
    const cfun = await this.send("AT+CFUN=1,1");
    if (cfun.error) {
      throw cfun.error;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.port.removeEventListener("disconnect", this.handlePortDisconnect);
    navigator.serial?.removeEventListener(
      "disconnect",
      this.handlePortDisconnect,
    );
    const cb = this.notifyData;
    this.notifyData = null;
    cb?.();
    try {
      await this.reader?.cancel();
    } catch {
      void 0;
    }
    try {
      this.reader?.releaseLock();
    } catch {
      void 0;
    }
    if (this.readLoopDone) {
      await this.readLoopDone;
    }
    try {
      this.writer?.releaseLock();
    } catch {
      void 0;
    }
    try {
      await this.port.close();
    } catch {
      void 0;
    }
    this.reader = null;
    this.writer = null;
  }
}
