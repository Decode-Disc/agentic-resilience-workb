import { z } from "zod";

/** A parameter's model-facing description, or the reason its name alone carries its meaning and rule. */
export type ToolParameterGuidance = string | { evident: string };

/** Guidance for the optional workingNotes field every native completion offers; the executor retains them as not established facts. */
export const WORKING_NOTES_GUIDANCE =
    "Optional notes retained for this mission's later invocations and shown back as not established facts.";

const evidentParameters = z.registry<{ reason: string }>();

function unwrapped(schema: z.ZodType): z.ZodType {
    let current = schema;
    while (
        current instanceof z.ZodOptional ||
        current instanceof z.ZodNullable ||
        current instanceof z.ZodDefault ||
        current instanceof z.ZodReadonly
    )
        current = current.unwrap() as z.ZodType;
    return current;
}

function described(field: z.ZodType) {
    return (
        z.globalRegistry.get(field)?.description !== undefined ||
        z.globalRegistry.get(unwrapped(field))?.description !== undefined
    );
}

function markedEvident(field: z.ZodType) {
    return (
        evidentParameters.has(field) || evidentParameters.has(unwrapped(field))
    );
}

function parameterAt(schema: z.ZodObject, path: string): z.ZodType {
    let container: z.ZodType = schema;
    let field: z.ZodType | undefined;
    for (const segment of path.split(".")) {
        const [, name, suffix = ""] = /^([^[|]+)((?:\[\]|\|\d+)*)$/.exec(
            segment,
        ) ?? [undefined, undefined];
        const object = unwrapped(container);
        if (!name || !(object instanceof z.ZodObject))
            throw new Error(`Unknown tool parameter path ${path}`);
        field = object.shape[name] as z.ZodType | undefined;
        if (!field) throw new Error(`Unknown tool parameter path ${path}`);
        for (const step of suffix.match(/\[\]|\|\d+/g) ?? []) {
            const inner = unwrapped(field);
            if (step === "[]" && inner instanceof z.ZodArray)
                field = inner.element as z.ZodType;
            else if (step !== "[]" && inner instanceof z.ZodUnion)
                field = inner.options[Number(step.slice(1))] as
                    | z.ZodType
                    | undefined;
            else field = undefined;
            if (!field) throw new Error(`Unknown tool parameter path ${path}`);
        }
        container = field;
    }
    if (!field) throw new Error(`Unknown tool parameter path ${path}`);
    return field;
}

/**
 * Records, in place, the guidance for named parameters of a tool input schema and returns the schema.
 * Paths use `.` for object fields, `[]` for array items and `|n` for union members (`changes[].contributionId`).
 * A string becomes the parameter's JSON Schema description; `{ evident }` records why no description is needed.
 * An unknown path, or a parameter that already carries a description, throws.
 */
export function guideToolParameters<Schema extends z.ZodObject>(
    schema: Schema,
    guidance: Record<string, ToolParameterGuidance>,
): Schema {
    for (const [path, entry] of Object.entries(guidance)) {
        const field = parameterAt(schema, path);
        if (described(field) || markedEvident(field))
            throw new Error(`Tool parameter ${path} already has guidance`);
        if (typeof entry === "string")
            z.globalRegistry.add(field, {
                ...z.globalRegistry.get(field),
                description: entry,
            });
        else evidentParameters.add(field, { reason: entry.evident });
    }
    return schema;
}

/**
 * Lists the parameters that carry neither a description nor an evident mark.
 * Convex identifiers (described when projected), fixed literals and containers whose members are checked are exempt.
 */
export function undecidedToolParameters(schema: z.ZodObject): string[] {
    const undecided: string[] = [];
    const visit = (field: z.ZodType, path: string) => {
        const inner = unwrapped(field);
        if (inner instanceof z.ZodObject) {
            for (const [name, child] of Object.entries(inner.shape))
                visit(child as z.ZodType, path ? `${path}.${name}` : name);
            return;
        }
        if (
            inner instanceof z.ZodArray &&
            unwrapped(inner.element as z.ZodType) instanceof z.ZodObject
        )
            return visit(inner.element as z.ZodType, `${path}[]`);
        if (
            inner instanceof z.ZodUnion &&
            inner.options.every(
                (option) =>
                    unwrapped(option as z.ZodType) instanceof z.ZodObject,
            )
        ) {
            inner.options.forEach((option, index) => {
                visit(option as z.ZodType, `${path}|${index}`);
            });
            return;
        }
        if (inner instanceof z.ZodLiteral || inner instanceof z.ZodCustom)
            return;
        if (!described(field) && !markedEvident(field)) undecided.push(path);
    };
    visit(schema, "");
    return undecided;
}
