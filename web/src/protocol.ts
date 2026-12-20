import spec from "../../protocol/spec.json" with { type: "json" };

export const SPEC = spec;
export const SAMSUNG_VID_NUM = Number.parseInt(spec.samsungVID, 16);

const FIELD_PATTERN = /([A-Z0-9_]+)\(([^)]*)\)/g;
const CSC_PATTERN = /^[A-Z]{3}$/;
const BOUNDS_PATTERN = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/;

export interface DeviceInfo {
  model: string;
  csc: string;
  omcCode: string;
  serial: string;
  imei: string;
  swVer: string;
  fields: Record<string, string>;
}

export interface ADBStatus {
  blockATCmd: string;
  autoBlocker: string;
  bcServiceFrozen: boolean;
}

export interface ATResponse {
  command: string;
  lines: string[];
  raw: string;
  ok: boolean;
}

export interface ErrorClassification {
  error: string | null;
  specific: boolean;
}

export interface CSCMeta {
  region: string;
  callRecording?: boolean;
}

export const CSC_DIRECTORY: Record<string, CSCMeta> = {
  XXV: { region: "Vietnam", callRecording: true },
  INS: { region: "India", callRecording: true },
  SEK: { region: "Ukraine", callRecording: true },
  THL: { region: "Thailand", callRecording: true },
  ILO: { region: "Israel", callRecording: true },
  XID: { region: "Indonesia", callRecording: true },
  EGY: { region: "Egypt", callRecording: true },
  TUN: { region: "Tunisia", callRecording: true },
  SLK: { region: "Sri Lanka", callRecording: true },
  BKD: { region: "Bangladesh", callRecording: true },
  EUX: { region: "Europe (EU)" },
  EUY: { region: "Europe (non-EU)" },
  XAA: { region: "USA (Unlocked)" },
  XAC: { region: "Canada" },
  BTU: { region: "United Kingdom" },
  DBT: { region: "Germany" },
  XEF: { region: "France" },
  ITV: { region: "Italy" },
  PHE: { region: "Spain" },
  PHN: { region: "Netherlands" },
  XEO: { region: "Poland" },
  SER: { region: "Russia" },
  SKZ: { region: "Kazakhstan" },
  CAU: { region: "Caucasus" },
  TUR: { region: "Turkey" },
  KSA: { region: "Saudi Arabia" },
  XSG: { region: "UAE" },
  MID: { region: "Iraq" },
  AFG: { region: "Afghanistan" },
  TGY: { region: "Hong Kong" },
  BRI: { region: "Taiwan" },
  KOO: { region: "South Korea" },
  XSA: { region: "Australia" },
  XNZ: { region: "New Zealand" },
  XSP: { region: "Singapore" },
  XME: { region: "Malaysia" },
  XTC: { region: "Philippines" },
  ZTO: { region: "Brazil" },
  MXO: { region: "Mexico" },
  ARO: { region: "Argentina" },
  CHO: { region: "Chile" },
  COO: { region: "Colombia" },
  XFA: { region: "South Africa" },
};

export function validCSC(csc: string): boolean {
  return CSC_PATTERN.test(csc);
}

export function splitLines(raw: string): string[] {
  return raw
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function terminated(raw: string): { done: boolean; ok: boolean } {
  for (const line of splitLines(raw)) {
    const upper = line.toUpperCase();
    if (upper === "OK") {
      return { done: true, ok: true };
    }
    if (
      upper === "ERROR" ||
      upper.startsWith("+CME ERROR") ||
      upper.startsWith("+CMS ERROR")
    ) {
      return { done: true, ok: false };
    }
  }
  return { done: false, ok: false };
}

export function classifyResponseError(raw: string): ErrorClassification {
  let generic: string | null = null;
  for (const line of splitLines(raw)) {
    const upper = line.toUpperCase();
    const isErr =
      upper === "ERROR" ||
      upper.startsWith("+CME ERROR") ||
      upper.startsWith("+CMS ERROR");
    if (upper.includes("NOT_ALLOWED_SLO")) {
      return {
        error: `phone screen is locked (${line}): unlock your phone and try again`,
        specific: true,
      };
    }
    if (upper.includes("PROTECTED_NO_TOK")) {
      return {
        error: `AT command blocked (${line}): enable Developer options -> '3GPP AT commands' (requires reboot), or keep *#0*# open`,
        specific: true,
      };
    }
    if (isErr && generic === null) {
      generic = `modem rejected command: ${line}`;
    }
  }
  return { error: generic, specific: false };
}

function devconPayload(raw: string): string {
  const matched = splitLines(raw).filter((line) =>
    line.toUpperCase().startsWith("+DEVCONINFO:"),
  );
  return matched.length > 0 ? matched.join("\n") : raw;
}

function firstField(fields: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (value) {
      return value;
    }
  }
  return "";
}

function omcFromVersion(model: string, ver: string): string {
  const parts = ver.split("/");
  if (parts.length < 2) {
    return "";
  }
  const shortModel = model.startsWith("SM-") ? model.slice(3) : model;
  const second = parts[1];
  const rest = second.startsWith(shortModel)
    ? second.slice(shortModel.length)
    : second;
  if (rest.length >= 3 && CSC_PATTERN.test(rest.slice(0, 3))) {
    return rest.slice(0, 3);
  }
  return "";
}

export function parseInfo(raw: string): DeviceInfo {
  const classified = classifyResponseError(raw);
  if (classified.error !== null) {
    throw new Error(classified.error);
  }
  const payload = devconPayload(raw);
  const fields: Record<string, string> = {};
  for (const match of payload.matchAll(FIELD_PATTERN)) {
    fields[match[1]] = match[2].trim();
  }
  const model = firstField(fields, "MN", "MODEL", "MODEL_NAME");
  const csc = firstField(fields, "PRD", "SALESCODE", "CSC");
  const serial = firstField(fields, "SN", "SERIAL");
  const imei = firstField(fields, "IMEI");
  const swVer = firstField(fields, "VER", "SW_VER", "SWVER");
  const omcCode =
    firstField(fields, "OMCCODE", "OMC") || omcFromVersion(model, swVer);
  if (!model && !csc && !omcCode && !serial && !imei && !swVer) {
    const text = splitLines(raw).join(" | ");
    throw new Error(`no DEVCONINFO fields in response: ${JSON.stringify(text)}`);
  }
  return { model, csc, omcCode, serial, imei, swVer, fields };
}

export function parseCSCList(raw: string): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  for (const line of raw.split("\n")) {
    let code = line.trim();
    if (code.startsWith("single/")) {
      code = code.slice("single/".length);
    } else if (code.startsWith("multi/")) {
      code = code.slice("multi/".length);
    }
    if (validCSC(code) && !seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes;
}

export function parseADBStatus(raw: string): ADBStatus {
  const parts = raw.split("---");
  const blockATCmd = (parts[0] ?? "").trim();
  const autoRaw = (parts[1] ?? "").trim();
  const autoBlocker = autoRaw && autoRaw !== "null" ? autoRaw : "";
  const bcServiceFrozen = (parts[2] ?? "").includes("isFrozen=true");
  return { blockATCmd, autoBlocker, bcServiceFrozen };
}

export function parsePoundCenter(xml: string): { x: number; y: number } | null {
  const nodePattern = /<node\b[^>]*>/g;
  for (const match of xml.matchAll(nodePattern)) {
    const tag = match[0];
    const resMatch = /resource-id=["']([^"']+)["']/.exec(tag);
    if (!resMatch || resMatch[1] !== spec.dialerPoundID) {
      continue;
    }
    const boundsMatch = /bounds=["']([^"']+)["']/.exec(tag);
    if (!boundsMatch) {
      return null;
    }
    const coords = BOUNDS_PATTERN.exec(boundsMatch[1]);
    if (!coords) {
      return null;
    }
    const x1 = Number.parseInt(coords[1], 10);
    const y1 = Number.parseInt(coords[2], 10);
    const x2 = Number.parseInt(coords[3], 10);
    const y2 = Number.parseInt(coords[4], 10);
    return {
      x: Math.trunc((x1 + x2) / 2),
      y: Math.trunc((y1 + y2) / 2),
    };
  }
  return null;
}

export function buildPlan(csc: string, reboot: boolean): string[] {
  const lines = [
    ...spec.unlockSequence,
    `AT+PRECONFG=2,${csc}   (fallback: AT+PRECONF=2,${csc})`,
  ];
  if (reboot) {
    lines.push("AT+SWATD=0", "AT+CFUN=1,1");
  }
  return lines;
}

export function maskValue(value: string): string {
  if (!value) {
    return "-";
  }
  if (value.length <= 4) {
    return "*".repeat(value.length);
  }
  return "*".repeat(value.length - 4) + value.slice(-4);
}

export function redactLogText(text: string, info: DeviceInfo | null): string {
  if (!info) {
    return text;
  }
  let out = text;
  if (info.imei) {
    out = out.replaceAll(info.imei, "[REDACTED_IMEI]");
  }
  if (info.serial) {
    out = out.replaceAll(info.serial, "[REDACTED_SERIAL]");
  }
  const un = info.fields["UN"];
  if (un) {
    out = out.replaceAll(un, "[REDACTED_UN]");
  }
  return out;
}
