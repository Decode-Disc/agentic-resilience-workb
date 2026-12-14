import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

/**
 * Public Convex endpoints that intentionally have no runtime caller yet.
 * Entries must be removed when the endpoint gains a caller or is deleted;
 * the check fails on stale entries whose endpoint no longer exists.
 */
export const ALLOWLIST = {
    phase5DeferredToPhase8: [
        "evidenceExecution.retryClaimGeneration",
        "evidenceExecution.retryEvidenceExtraction",
        "evidenceExecution.start",
        "evidenceSufficiency.decide",
        "execution.conversations.listMessages",
        "framing.get",
        "sourceRetrieval.searchApprovedSource",
        "sourceRetrievalActions.ensureApprovedSourceIndex",
        "sourcesMission.getPreparedMaterial",
        "workflowControls.approveCheckpoint",
        "workflowControls.cancel",
        "workflowControls.retry",
    ],
    adminOrCliEntrypoints: [
        "deploymentSettings.get",
        "deploymentSettings.update",
        "adminOperations.backfillPhase5Authority",
        "adminOperations.backfillSourceReviewProjection",
        "adminOperations.readInvocationVisibleOutput",
        "browserPreview.renderPreview",
        "evidenceArtifacts.adminReconcileArtifactStorage",
        "framingCitationPolicy.get",
        "framingCitationPolicy.set",
        "responseControl.audit",
    ],
} as const;

const SELF = "scripts/check-convex-dead-endpoints.ts";
const PUBLIC_BUILDERS = new Set(["query", "mutation", "action"]);
const SCAN_DIRECTORIES = ["convex", "src", "scripts", "e2e"] as const;
const EXCLUDED_PREFIXES = [
    "src/__tests__/",
    "convex/_generated/",
    "scripts/evaluations/archives/",
    "scripts/evaluations/source-selection/runs/",
] as const;
// String-based CLI references use the Convex function-name form
// "<modulePath>:<exportName>", e.g. "execution/fixtures:start".
const CLI_REFERENCE =
    /^([A-Za-z][A-Za-z0-9_]*(?:\/[A-Za-z][A-Za-z0-9_]*)*):([A-Za-z_][A-Za-z0-9_]*)$/;

type Finding = { file: string; line: number; rule: string; message: string };
type Endpoint = { key: string; file: string; line: number };

function isExcluded(relativePath: string): boolean {
    return EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix));
}

function* walk(root: string, directory: string): Generator<string> {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === "_generated") continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) yield* walk(root, path);
        else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
            const relativePath = relative(root, path).replaceAll("\\", "/");
            if (!isExcluded(relativePath) && relativePath !== SELF) yield path;
        }
    }
}

function unwrap(node: ts.Node): ts.Node {
    return ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
        ? unwrap(node.expression)
        : node;
}

function builderName(node: ts.Node): string | undefined {
    const unwrapped = unwrap(node);
    if (!ts.isCallExpression(unwrapped)) return undefined;
    const callee = unwrap(unwrapped.expression);
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    return undefined;
}

function moduleKey(relativePath: string): string {
    return relativePath
        .slice("convex/".length)
        .replace(/\.tsx?$/, "")
        .split("/")
        .join(".");
}

function collectEndpoints(
    sources: ReadonlyMap<string, ts.SourceFile>,
): Map<string, Endpoint> {
    const endpoints = new Map<string, Endpoint>();
    for (const [file, source] of sources) {
        if (!file.startsWith("convex/") || file.endsWith(".tsx")) continue;
        const prefix = moduleKey(file);
        for (const statement of source.statements) {
            if (
                !ts.isVariableStatement(statement) ||
                !statement.modifiers?.some(
                    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
                )
            )
                continue;
            for (const declaration of statement.declarationList.declarations) {
                if (
                    !ts.isIdentifier(declaration.name) ||
                    !declaration.initializer
                )
                    continue;
                const builder = builderName(declaration.initializer);
                if (!builder || !PUBLIC_BUILDERS.has(builder)) continue;
                const key = `${prefix}.${declaration.name.text}`;
                endpoints.set(key, {
                    key,
                    file,
                    line:
                        source.getLineAndCharacterOfPosition(
                            declaration.getStart(source),
                        ).line + 1,
                });
            }
        }
    }
    return endpoints;
}

function isGeneratedApiImport(specifier: string): boolean {
    return /(?:^|\/)_generated\/api(?:\.(?:js|mjs|cjs|ts|tsx))?$/.test(
        specifier,
    );
}

/** Resolve a value chain rooted at the generated `api` object to its segments after `api`. */
function collectReferences(source: ts.SourceFile): Set<string> {
    const references = new Set<string>();
    const rootNames = new Set<string>();
    const namespaceNames = new Set<string>();
    const aliases = new Map<string, ts.Node>();

    const collectBindings = (node: ts.Node) => {
        if (ts.isImportDeclaration(node)) {
            const clause = node.importClause;
            const specifier = ts.isStringLiteral(node.moduleSpecifier)
                ? node.moduleSpecifier.text
                : undefined;
            if (
                clause &&
                specifier &&
                isGeneratedApiImport(specifier) &&
                clause.phaseModifier !== ts.SyntaxKind.TypeKeyword
            ) {
                const bindings = clause.namedBindings;
                if (bindings && ts.isNamedImports(bindings)) {
                    for (const element of bindings.elements)
                        if (
                            !element.isTypeOnly &&
                            (element.propertyName ?? element.name).text ===
                                "api"
                        )
                            rootNames.add(element.name.text);
                } else if (bindings && ts.isNamespaceImport(bindings)) {
                    namespaceNames.add(bindings.name.text);
                }
            }
        }
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer
        )
            aliases.set(node.name.text, node.initializer);
        node.forEachChild(collectBindings);
    };
    collectBindings(source);

    const resolveChain = (
        input: ts.Node,
        seen: ReadonlySet<string> = new Set(),
    ): string[] | undefined => {
        const node = unwrap(input);
        if (ts.isIdentifier(node)) {
            if (rootNames.has(node.text)) return [];
            if (seen.has(node.text)) return undefined;
            const value = aliases.get(node.text);
            return value
                ? resolveChain(value, new Set([...seen, node.text]))
                : undefined;
        }
        if (ts.isPropertyAccessExpression(node)) {
            if (
                ts.isIdentifier(node.expression) &&
                namespaceNames.has(node.expression.text) &&
                node.name.text === "api"
            )
                return [];
            const base = resolveChain(node.expression, seen);
            return base ? [...base, node.name.text] : undefined;
        }
        if (
            ts.isElementAccessExpression(node) &&
            ts.isStringLiteral(node.argumentExpression)
        ) {
            if (
                ts.isIdentifier(node.expression) &&
                namespaceNames.has(node.expression.text) &&
                node.argumentExpression.text === "api"
            )
                return [];
            const base = resolveChain(node.expression, seen);
            return base ? [...base, node.argumentExpression.text] : undefined;
        }
        return undefined;
    };

    const visit = (node: ts.Node) => {
        // Type-only uses (TypeQueryNode `typeof api.mod.fn`, FunctionReturnType
        // arguments, annotations) must never count as a runtime reference.
        if (ts.isTypeNode(node)) return;
        if (ts.isImportDeclaration(node)) return;
        if (
            ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node)
        ) {
            const match = CLI_REFERENCE.exec(node.text);
            if (match?.[1] && match[2])
                references.add(`${match[1].replaceAll("/", ".")}.${match[2]}`);
        }
        if (
            ts.isPropertyAccessExpression(node) ||
            ts.isElementAccessExpression(node)
        ) {
            const segments = resolveChain(node);
            if (segments && segments.length >= 2)
                references.add(segments.join("."));
        }
        node.forEachChild(visit);
    };
    visit(source);
    return references;
}

export function checkConvexDeadEndpoints(root: string): readonly Finding[] {
    const definitionFiles = [...walk(root, resolve(root, "convex"))].filter(
        (file) => file.endsWith(".ts"),
    );
    const scanFiles = SCAN_DIRECTORIES.flatMap((directory) => [
        ...walk(root, resolve(root, directory)),
    ]);
    const files = [...new Set([...definitionFiles, ...scanFiles])];
    const sources = new Map<string, ts.SourceFile>();
    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: files });
        for (const path of files) {
            const project = snapshot.getDefaultProjectForFile(path);
            const source = project?.program.getSourceFile(path);
            if (!source || !project) throw new Error(`Cannot parse ${path}`);
            sources.set(relative(root, path).replaceAll("\\", "/"), source);
        }
    } finally {
        api.close();
    }

    const endpoints = collectEndpoints(sources);
    const referenced = new Set<string>();
    for (const [file, source] of sources) {
        if (
            !SCAN_DIRECTORIES.some((directory) =>
                file.startsWith(`${directory}/`),
            )
        )
            continue;
        for (const key of collectReferences(source)) referenced.add(key);
    }

    const findings: Finding[] = [];
    const allowlisted = new Map<string, string>();
    for (const [group, keys] of Object.entries(ALLOWLIST))
        for (const key of keys) {
            if (allowlisted.has(key))
                findings.push({
                    file: SELF,
                    line: 1,
                    rule: "duplicate-allowlist",
                    message: `${key} is listed more than once in the allowlist (${allowlisted.get(key)} and ${group})`,
                });
            else allowlisted.set(key, group);
            if (!endpoints.has(key))
                findings.push({
                    file: SELF,
                    line: 1,
                    rule: "stale-allowlist",
                    message: `${key} (${group}) no longer exists in convex/; remove it from the allowlist`,
                });
            else if (referenced.has(key))
                findings.push({
                    file: SELF,
                    line: 1,
                    rule: "stale-allowlist",
                    message: `${key} (${group}) now has a runtime reference; remove it from the allowlist`,
                });
        }

    for (const endpoint of endpoints.values()) {
        if (referenced.has(endpoint.key) || allowlisted.has(endpoint.key))
            continue;
        findings.push({
            file: endpoint.file,
            line: endpoint.line,
            rule: "dead-endpoint",
            message: `${endpoint.key} is a public Convex endpoint with no runtime reference in convex/, src/, scripts/, or e2e/; remove it or add it to a categorized allowlist in ${SELF}`,
        });
    }
    findings.sort(
        (a, b) =>
            a.file.localeCompare(b.file) ||
            a.line - b.line ||
            a.message.localeCompare(b.message),
    );
    return findings;
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = checkConvexDeadEndpoints(process.cwd());
    for (const finding of findings)
        console.error(
            `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`,
        );
    if (findings.length) process.exitCode = 1;
    else console.log("Convex dead-endpoint checks passed.");
}
