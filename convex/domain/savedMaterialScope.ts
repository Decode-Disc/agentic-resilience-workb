import { v } from "convex/values";
export const SAVED_MATERIAL_DEFINITION_ID = "saved_material_inspection_v1";
export const SCOPED_DOCUMENTARY_INSPECTION_VERSION = 10;
export const SOURCES_TOOL_GUIDANCE_VERSION = 26;
export const savedMaterialScopeValidator = v.object({
    kind: v.literal("saved_material_inspection_v1"),
    corpusRevisionId: v.id("corpusRevisions"),
});
export const savedMaterialStateValidator = v.object({
    kind: v.literal("saved_material_inspection_v1"),
    inspectedCaptureIds: v.array(v.id("sourceCaptures")),
});
