import assert from "node:assert/strict";
import { describe, it } from "node:test";
import testdata from "../../protocol/testdata.json" with { type: "json" };
import {
  classifyResponseError,
  parseADBStatus,
  parseCSCList,
  parseInfo,
  parsePoundCenter,
  terminated,
} from "./protocol.ts";

describe("shared protocol fixtures", () => {
  it("terminated", () => {
    for (const tc of testdata.terminated) {
      const got = terminated(tc.raw);
      assert.deepEqual(got, { done: tc.done, ok: tc.ok }, tc.name);
    }
  });

  it("parseInfo valid", () => {
    for (const tc of testdata.parseInfoValid) {
      const got = parseInfo(tc.raw);
      assert.equal(got.model, tc.model, `${tc.name} model`);
      assert.equal(got.csc, tc.csc, `${tc.name} csc`);
      assert.equal(got.omcCode, tc.omc, `${tc.name} omc`);
      assert.equal(got.serial, tc.serial, `${tc.name} serial`);
      assert.equal(got.imei, tc.imei, `${tc.name} imei`);
      assert.equal(got.swVer, tc.swVer, `${tc.name} swVer`);
    }
  });

  it("parseInfo errors", () => {
    for (const tc of testdata.parseInfoErrors) {
      assert.throws(
        () => parseInfo(tc.raw),
        (err: unknown) => {
          assert.ok(err instanceof Error, `${tc.name}: expected Error`);
          for (const part of tc.wantParts) {
            assert.ok(
              err.message.includes(part),
              `${tc.name}: ${err.message} does not include ${part}`,
            );
          }
          return true;
        },
        tc.name,
      );
    }
  });

  it("classifyResponseError", () => {
    for (const tc of testdata.classifyResponseError) {
      const got = classifyResponseError(tc.raw);
      assert.equal(got.error !== null, tc.hasError, `${tc.name} hasError`);
      assert.equal(got.specific, tc.specific, `${tc.name} specific`);
    }
  });

  it("parseCSCList", () => {
    for (const tc of testdata.parseCSCList) {
      const got = parseCSCList(tc.raw);
      assert.deepEqual(got, tc.want, tc.name);
    }
  });

  it("parseADBStatus", () => {
    for (const tc of testdata.parseADBStatus) {
      const got = parseADBStatus(tc.raw);
      assert.deepEqual(
        got,
        {
          blockATCmd: tc.blockATCmd,
          autoBlocker: tc.autoBlocker,
          bcServiceFrozen: tc.bcServiceFrozen,
        },
        tc.name,
      );
    }
  });

  it("parsePoundCenter", () => {
    for (const tc of testdata.parsePoundCenter) {
      const got = parsePoundCenter(tc.xml);
      if (!tc.ok) {
        assert.equal(got, null, tc.name);
      } else {
        assert.deepEqual(got, { x: tc.x, y: tc.y }, tc.name);
      }
    }
  });
});
