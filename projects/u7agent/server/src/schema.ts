/**
 * API 契約の正 (DTO 名と optional 扱いは client と揃える)。
 * 既存 import 経路を保つため、ドメイン別 `schema/` を再エクスポートするバレル。
 */

export * from "./schema/common";
export * from "./schema/conversations";
export * from "./schema/messages";
export * from "./schema/spaces";
export * from "./schema/files";
export * from "./schema/skills";
export * from "./schema/secrets";
export * from "./schema/catalog";
export * from "./schema/content";
export * from "./schema/sharing";
export * from "./schema/github";
export * from "./schema/settings";
export * from "./schema/runtime";
export * from "./schema/session";
export * from "./schema/backup";
