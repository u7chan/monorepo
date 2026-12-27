import { expect, test } from "bun:test";
import { copyPattern, pastePattern, snapTime } from "./manual.js";

test("負のオフセットと3拍子を考慮して最寄りの小節頭に寄せる", () => {
  const grid = Array.from({ length: 36 }, (_, i) => i / 10 - 0.5);
  expect(snapTime(0.02, grid, 12, 0, 3)).toBeCloseTo(0.7);
  expect(snapTime(1.6, grid, 12, 0, 3)).toBeCloseTo(1.9);
});
test("テンポ変化があるグリッドで分割単位を切り替える", () => {
  const grid = [0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 0.9, 1.1, 1.3];
  expect(snapTime(0.74, grid, 4, 0, 2)).toBe(0.5);
  expect(snapTime(0.74, grid, 2, 0, 2)).toBe(0.9);
  expect(snapTime(0.74, grid, 1, 0, 2)).toBe(0.7);
  expect(snapTime(0.74, grid, 0, 0, 2)).toBe(0.74);
});
test("反復の終端と範囲外の線はスナップ対象から除く", () => {
  expect(snapTime(0.98, [0, 0.5, 1], 1, 0.25, 1)).toBe(0.5);
  expect(snapTime(0.98, [0, 0.5, 1], 2, 0.25, 1)).toBeNull();
});

test("1拍の境界をまたがず、テンポ変更後も拍内の位置を保って貼り付ける", () => {
  const grid = [0, 0.1, 0.2, 0.3, 0.4, 0.6, 0.8, 1, 1.2];
  const pattern = copyPattern([0, 0.05, 0.3, 0.4], grid, 0, 4, 1.2);
  expect(pastePattern([0.5, 0.7], grid, 4, pattern, 1.2)).toEqual([
    0.4, 0.5, 0.7, 1,
  ]);
});
test("3拍子の1小節を曲末に貼り付けるときに範囲外の音を除く", () => {
  const grid = Array.from({ length: 16 }, (_, i) => i / 10);
  const pattern = copyPattern(
    [0, 0.2, 0.35, 0.38, 1.1, 1.2],
    grid,
    0,
    12,
    1.56,
  );
  expect(pastePattern([], grid, 12, pattern, 1.56)).toEqual([1.2, 1.4, 1.55]);
});
