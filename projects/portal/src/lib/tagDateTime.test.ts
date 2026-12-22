import { describe, expect, test } from "bun:test";
import { formatTagAge, formatTagDateTime } from "./tagDateTime";

describe("formatTagDateTime", () => {
  test("UTC の日時を JST の YYYY-MM-DD HH:mm:ss で返す", () => {
    expect(formatTagDateTime("2026-11-13T13:06:22Z")).toBe("2026-11-13 22:06:22");
    expect(formatTagDateTime("2026-11-13T13:06:22.987Z")).toBe("2026-11-13 22:06:22");
  });

  test("UTC で日付をまたぐ時刻は JST の翌日になる", () => {
    expect(formatTagDateTime("2026-11-13T23:30:00Z")).toBe("2026-11-14 08:30:00");
    expect(formatTagDateTime("2026-11-13T15:00:00Z")).toBe("2026-11-14 00:00:00");
    expect(formatTagDateTime("2026-11-13T14:59:59Z")).toBe("2026-11-13 23:59:59");
  });

  test("日時が無い、または解析できない場合は undefined を返す", () => {
    expect(formatTagDateTime(undefined)).toBeUndefined();
    expect(formatTagDateTime("")).toBeUndefined();
    expect(formatTagDateTime("not-a-date")).toBeUndefined();
  });
});

describe("formatTagAge", () => {
  const now = Date.parse("2026-11-13T12:00:00Z");

  test.each([
    ["2026-11-13T11:59:01Z", "just now"],
    ["2026-11-13T11:59:00Z", "1m ago"],
    ["2026-11-13T11:00:01Z", "59m ago"],
    ["2026-11-13T11:00:00Z", "1h ago"],
    ["2026-11-12T12:00:01Z", "23h ago"],
    ["2026-11-12T12:00:00Z", "1d ago"],
    ["2026-10-04T12:00:00Z", "40d ago"],
  ])("%s を %s と表す", (createdAt, expected) => {
    expect(formatTagAge(createdAt, now)).toBe(expected);
  });

  test("時計のずれで未来になったビルドは just now にする", () => {
    expect(formatTagAge("2026-11-13T12:00:30Z", now)).toBe("just now");
  });

  test("日時が無い・読めないときは undefined を返す", () => {
    expect(formatTagAge(undefined, now)).toBeUndefined();
    expect(formatTagAge("not-a-date", now)).toBeUndefined();
  });
});
