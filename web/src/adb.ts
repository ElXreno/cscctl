import { Adb, AdbDaemonTransport } from "@yume-chan/adb";
import AdbWebCredentialStore from "@yume-chan/adb-credential-web";
import {
  AdbDaemonWebUsbDevice,
  AdbDaemonWebUsbDeviceManager,
} from "@yume-chan/adb-daemon-webusb";
import {
  type ADBStatus,
  SAMSUNG_VID_NUM,
  SPEC,
  parseADBStatus,
  parseCSCList,
  parsePoundCenter,
} from "./protocol.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isWebUsbSupported(): boolean {
  return AdbDaemonWebUsbDeviceManager.BROWSER !== undefined;
}

export class AdbClient {
  private readonly adb: Adb;
  private readonly rawDevice: USBDevice;
  private readonly onDisconnect?: () => void;
  private closed = false;
  private disconnectFired = false;
  private readonly handleUsbDisconnect = (e: USBConnectionEvent): void => {
    if (e.device === this.rawDevice) {
      this.fireDisconnect();
    }
  };
  readonly deviceName: string;
  readonly serial: string;

  private constructor(
    adb: Adb,
    rawDevice: USBDevice,
    deviceName: string,
    serial: string,
    onDisconnect?: () => void,
  ) {
    this.adb = adb;
    this.rawDevice = rawDevice;
    this.deviceName = deviceName;
    this.serial = serial;
    this.onDisconnect = onDisconnect;
    navigator.usb?.addEventListener("disconnect", this.handleUsbDisconnect);
    void this.adb.disconnected.then(() => this.fireDisconnect());
  }

  private fireDisconnect(): void {
    if (this.closed || this.disconnectFired) {
      return;
    }
    this.disconnectFired = true;
    navigator.usb?.removeEventListener("disconnect", this.handleUsbDisconnect);
    this.onDisconnect?.();
  }

  static async connect(
    allDevices: boolean,
    onPromptAuth?: () => void,
    onDisconnect?: () => void,
  ): Promise<AdbClient> {
    const manager = AdbDaemonWebUsbDeviceManager.BROWSER;
    if (!manager) {
      throw new Error("WebUSB is not supported in this browser");
    }
    const device = await manager.requestDevice(
      allDevices ? undefined : { filters: [{ vendorId: SAMSUNG_VID_NUM }] },
    );
    if (!device) {
      throw new Error("no ADB device selected");
    }
    let connection;
    try {
      connection = await device.connect();
    } catch (err) {
      if (err instanceof AdbDaemonWebUsbDevice.DeviceBusyError) {
        throw new Error(
          "ADB USB interface is busy. Close other ADB tools or run 'adb kill-server', then try again.",
        );
      }
      throw err;
    }
    onPromptAuth?.();
    const credentialStore = new AdbWebCredentialStore("cscctl");
    const transport = await AdbDaemonTransport.authenticate({
      serial: device.serial,
      connection,
      credentialStore,
    });
    const adb = new Adb(transport);
    return new AdbClient(
      adb,
      device.raw,
      device.name || device.serial,
      device.serial,
      onDisconnect,
    );
  }

  async shell(command: string, timeoutMs = 10000): Promise<string> {
    const run = async (): Promise<string> => {
      if (this.adb.subprocess.shellProtocol?.isSupported) {
        const res = await this.adb.subprocess.shellProtocol.spawnWaitText(command);
        return res.stdout;
      }
      return this.adb.subprocess.noneProtocol.spawnWaitText(command);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                "ADB request timed out - device may have disconnected; try Disconnect and Connect again",
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async readStatus(): Promise<ADBStatus> {
    const out = await this.shell(
      `getprop persist.radio.block_atcmd.status; echo ---; v=$(settings get secure rampart_main_switch_enabled 2>/dev/null); if [ -z "$v" ] || [ "$v" = null ]; then v=$(settings get secure rampart_enabled 2>/dev/null); fi; printf '%s\\n' "$v"; echo ---; dumpsys activity processes com.sec.bcservice 2>/dev/null | grep -o 'isFrozen=[a-z]*' | head -n 1`,
    );
    return parseADBStatus(out);
  }

  async availableCSCs(): Promise<string[]> {
    for (const path of SPEC.cscListPaths) {
      try {
        const out = await this.shell(`cat ${path} 2>/dev/null`);
        const codes = parseCSCList(out);
        if (codes.length > 0) {
          return codes.sort();
        }
      } catch {
        continue;
      }
    }
    return [];
  }

  async isTestMenuFocused(): Promise<boolean> {
    const out = await this.shell(
      "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'",
    );
    return out.includes(SPEC.testMenuPackage);
  }

  async openTestMenu(): Promise<void> {
    if (await this.isTestMenuFocused()) {
      return;
    }
    await this.shell(
      `am start -W -a android.intent.action.DIAL -p ${SPEC.dialerPackage} -d 'tel:*%230*'`,
    );
    const xml = await this.shell(
      `uiautomator dump ${SPEC.uiDumpRemotePath} >/dev/null && cat ${SPEC.uiDumpRemotePath}; rm -f ${SPEC.uiDumpRemotePath}`,
    );
    const center = parsePoundCenter(xml);
    if (!center) {
      throw new Error(
        `could not locate '#' button (${SPEC.dialerPoundID}) in Samsung dialer; unlock the screen and try again`,
      );
    }
    await this.shell(`input tap ${center.x} ${center.y}`);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (await this.isTestMenuFocused()) {
        return;
      }
      await sleep(250);
    }
    throw new Error(
      "test menu (*#0*#) did not open; unlock the screen and check that Auto Blocker is off",
    );
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    navigator.usb?.removeEventListener("disconnect", this.handleUsbDisconnect);
    try {
      await this.adb.close();
    } catch {
      return;
    }
  }
}
