import { existsSync, readdirSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

const GRAPH_ROOTS = ["convex", "src", "scripts", "e2e"] as const;
const GRAPH_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".mjs"]);
const EXCLUDED_PREFIXES = [
    "src/__tests__/",
    "convex/_generated/",
    "scripts/evaluations/archives/",
    "scripts/evaluations/source-selection/runs/",
];
const EXCLUDED_DIRECTORIES = new Set(
    EXCLUDED_PREFIXES.map((prefix) => prefix.slice(0, -1)),
);
const REGISTERED_NAMES = new Set([
    "query",
    "mutation",
    "action",
    "internalQuery",
    "internalMutation",
    "internalAction",
    "httpAction",
]);
const KEY_SEPARATOR = "\0";

/**
 * Value exports intentionally kept public for unit/integration test contracts
 * (outside the runtime importer graph). Entries are staleness-checked: the
 * check fails if an entry is removed, unexported, or gains a runtime importer.
 */
const TEST_ONLY_ALLOWLIST = new Set<string>([
    "convex/domain/sourcePassages.ts:LOCATOR_VERSION",
    "convex/domain/sourcePassages.ts:PDF_LOCATOR_VERSION",
    "convex/domain/sourceQualificationVersions.ts:SOURCE_QUALIFICATION_VERSION",
    "convex/domain/sourceSelectionPolicy.ts:buildSourceSelectionProposal",
    "convex/domain/sourceSelectionPolicy.ts:evaluateSourceCoverage",
    "convex/domain/sourceUsage.ts:projectSourceQualificationForReview",
    "convex/domain/sourceUsage.ts:sourceQualificationReviewValidator",
    "convex/domain/documentaryUsePolicy.ts:controlledDocumentaryUse",
    "convex/domain/evidencePolicy.ts:POLICY_RULE_IDS",
    "convex/domain/showcaseManifest.ts:clearShowcaseManifests",
    "convex/domain/sources.ts:sourcesReadingReferenceWindow",
    "convex/domain/workbenchContracts.ts:unresolvedAdjustFramingInput",
    "convex/execution/agentCatalog.ts:assertOperationContract",
    "convex/execution/agentCatalog.ts:bindAgentDefinition",
    "convex/execution/agentSkills.ts:skillPackage",
    "convex/execution/approvalContracts.ts:approvalStatusValidator",
    "convex/execution/approvalContracts.ts:approvalOutcomeValidator",
    "convex/execution/errors.ts:AUTHORITY_FAILURE_CODES",
    "convex/execution/internalExecutionCodes.ts:INTERNAL_EXECUTION_CODES",
    "convex/execution/toolParameterGuidance.ts:undecidedToolParameters",
    "src/lib/presentation/approvals.ts:APPROVAL_STALE_COPY",
]);

export type UnusedExport = {
    file: string;
    line: number;
    name: string;
    rule?: "unused-export" | "stale-allowlist";
};

type ExportInfo = {
    line: number;
    name: string;
};

function extensionOf(path: string): string {
    const base = path.slice(path.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    return dot <= 0 ? "" : base.slice(dot);
}

function isGraphFile(relativePath: string): boolean {
    return (
        GRAPH_EXTENSIONS.has(extensionOf(relativePath)) &&
        !EXCLUDED_PREFIXES.some((prefix) => relativePath.startsWith(prefix))
    );
}

function isTargetFile(relativePath: string): boolean {
    if (
        relativePath.startsWith("convex/domain/") ||
        relativePath.startsWith("convex/execution/")
    )
        return relativePath.endsWith(".ts");
    if (relativePath.startsWith("src/lib/")) {
        const extension = extensionOf(relativePath);
        return extension === ".ts" || extension === ".tsx";
    }
    return false;
}

function collectGraphFiles(root: string): string[] {
    const files: string[] = [];
    const walk = (relativeDir: string) => {
        const directory = relativeDir ? join(root, relativeDir) : root;
        if (!existsSync(directory)) return;
        const entries = readdirSync(directory, { withFileTypes: true }).sort(
            (a, b) => a.name.localeCompare(b.name),
        );
        for (const entry of entries) {
            const relativePath = relativeDir
                ? `${relativeDir}/${entry.name}`
                : entry.name;
            if (entry.isDirectory()) {
                if (
                    entry.name === "node_modules" ||
                    EXCLUDED_DIRECTORIES.has(relativePath)
                )
                    continue;
                walk(relativePath);
            } else if (entry.isFile() && isGraphFile(relativePath)) {
                files.push(resolve(root, relativePath));
            }
        }
    };
    for (const graphRoot of GRAPH_ROOTS) walk(graphRoot);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (
            entry.isFile() &&
            entry.name.includes(".config.") &&
            GRAPH_EXTENSIONS.has(extensionOf(entry.name))
        )
            files.push(resolve(root, entry.name));
    }
    return files.sort();
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function hasModifier(
    modifiers: readonly ts.ModifierLike[] | undefined,
    kind: ts.SyntaxKind,
): boolean {
    return modifiers?.some((modifier) => modifier.kind === kind) ?? false;
}

function bindingIdentifiers(name: ts.BindingName): ts.Identifier[] {
    if (ts.isIdentifier(name)) return [name];
    const identifiers: ts.Identifier[] = [];
    for (const element of name.elements)
        if (element.name) identifiers.push(...bindingIdentifiers(element.name));
    return identifiers;
}

function unwrap(node: ts.Node): ts.Node {
    return ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
        ? unwrap(node.expression)
        : node;
}

function registeredCalleeName(expression: ts.Expression): string | undefined {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isCallExpression(node)) return registeredCalleeName(node.expression);
    return undefined;
}

function isRegisteredInitializer(
    initializer: ts.Expression | undefined,
): boolean {
    if (!initializer) return false;
    const node = unwrap(initializer);
    return (
        ts.isCallExpression(node) &&
        REGISTERED_NAMES.has(registeredCalleeName(node.expression) ?? "")
    );
}

function registeredExportNames(source: ts.SourceFile): Set<string> {
    const names = new Set<string>();
    for (const statement of source.statements) {
        if (ts.isVariableStatement(statement)) {
            if (!hasModifier(statement.modifiers, ts.SyntaxKind.ExportKeyword))
                continue;
            for (const declaration of statement.declarationList.declarations)
                if (isRegisteredInitializer(declaration.initializer))
                    for (const identifier of bindingIdentifiers(
                        declaration.name,
                    ))
                        names.add(identifier.text);
        } else if (
            ts.isExportAssignment(statement) &&
            isRegisteredInitializer(statement.expression)
        )
            names.add("default");
    }
    return names;
}

/** Collect direct value exports; pure type and interface exports are never reported. */
function collectDirectExports(source: ts.SourceFile): Map<string, ExportInfo> {
    const localKinds = new Map<string, "value" | "type">();
    const markLocal = (name: string, kind: "value" | "type") => {
        if (kind === "value" || !localKinds.has(name))
            localKinds.set(name, kind);
    };
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) {
            const clause = statement.importClause;
            if (!clause) continue;
            const clauseKind =
                clause.phaseModifier === ts.SyntaxKind.TypeKeyword
                    ? "type"
                    : "value";
            if (clause.name) markLocal(clause.name.text, clauseKind);
            const bindings = clause.namedBindings;
            if (bindings && ts.isNamedImports(bindings))
                for (const element of bindings.elements)
                    markLocal(
                        element.name.text,
                        element.isTypeOnly ? "type" : clauseKind,
                    );
            else if (bindings && ts.isNamespaceImport(bindings))
                markLocal(bindings.name.text, clauseKind);
        } else if (
            ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isEnumDeclaration(statement)
        ) {
            if (statement.name) markLocal(statement.name.text, "value");
        } else if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations)
                for (const identifier of bindingIdentifiers(declaration.name))
                    markLocal(identifier.text, "value");
        } else if (
            ts.isInterfaceDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement)
        ) {
            markLocal(statement.name.text, "type");
        }
    }

    const exports = new Map<string, ExportInfo>();
    const addExport = (name: string, node: ts.Node) => {
        if (!exports.has(name))
            exports.set(name, { name, line: lineOf(source, node) });
    };
    for (const statement of source.statements) {
        if (
            ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isEnumDeclaration(statement)
        ) {
            if (!hasModifier(statement.modifiers, ts.SyntaxKind.ExportKeyword))
                continue;
            if (hasModifier(statement.modifiers, ts.SyntaxKind.DefaultKeyword))
                addExport("default", statement);
            else if (statement.name) addExport(statement.name.text, statement);
        } else if (ts.isVariableStatement(statement)) {
            if (!hasModifier(statement.modifiers, ts.SyntaxKind.ExportKeyword))
                continue;
            for (const declaration of statement.declarationList.declarations)
                for (const identifier of bindingIdentifiers(declaration.name))
                    addExport(identifier.text, identifier);
        } else if (ts.isExportAssignment(statement)) {
            addExport("default", statement);
        } else if (ts.isExportDeclaration(statement)) {
            const clause = statement.exportClause;
            if (!clause || statement.isTypeOnly) continue;
            if (ts.isNamespaceExport(clause)) {
                addExport(clause.name.text, clause);
            } else if (ts.isNamedExports(clause)) {
                for (const element of clause.elements) {
                    if (element.isTypeOnly) continue;
                    if (statement.moduleSpecifier) {
                        addExport(element.name.text, element);
                    } else {
                        const localName = (element.propertyName ?? element.name)
                            .text;
                        if (localKinds.get(localName) !== "type")
                            addExport(element.name.text, element);
                    }
                }
            }
        }
    }
    return exports;
}

function resolveSpecifier(
    importer: string,
    specifier: string,
    fileSet: ReadonlySet<string>,
): string | undefined {
    const clean = specifier.split("?")[0]?.split("#")[0] ?? "";
    let base: string | undefined;
    if (clean.startsWith("@convex/")) base = `convex/${clean.slice(8)}`;
    else if (clean.startsWith("@evaluations/"))
        base = `scripts/evaluations/${clean.slice(13)}`;
    else if (clean.startsWith("@scripts/")) base = `scripts/${clean.slice(9)}`;
    else if (clean.startsWith("@/")) base = `src/${clean.slice(2)}`;
    else if (clean.startsWith("."))
        base = normalize(join(dirname(importer), clean)).replaceAll("\\", "/");
    else return undefined;

    const candidates: string[] = [];
    const addCandidate = (candidate: string) => {
        if (!candidates.includes(candidate)) candidates.push(candidate);
    };
    addCandidate(base);
    if (/\.m?js$/.test(base)) {
        const stem = base.replace(/\.m?js$/, "");
        for (const extension of [".ts", ".tsx", ".mts", ".mjs"])
            addCandidate(`${stem}${extension}`);
    } else if (base.endsWith(".jsx")) {
        addCandidate(`${base.slice(0, -4)}.tsx`);
    }
    if (!extensionOf(base)) {
        for (const extension of [".ts", ".tsx", ".mts", ".mjs"])
            addCandidate(`${base}${extension}`);
    }
    for (const extension of [".ts", ".tsx", ".mts", ".mjs"])
        addCandidate(`${base}/index${extension}`);
    return candidates.find((candidate) => fileSet.has(candidate));
}

function keyOf(file: string, name: string): string {
    return `${file}${KEY_SEPARATOR}${name}`;
}

/**
 * Report value exports in `convex/domain`, `convex/execution`, and `src/lib` that no
 * non-test file under `convex/`, `src/`, `scripts/`, or `e2e/` imports. Files exporting
 * Convex registered functions are skipped because Convex consumes their handlers
 * dynamically through the generated API instead of static imports.
 */
export function checkUnusedExports(root: string): readonly UnusedExport[] {
    const absoluteFiles = collectGraphFiles(root);
    const files = absoluteFiles.map((path) =>
        relative(root, path).replaceAll("\\", "/"),
    );
    const fileSet = new Set(files);
    const directExportsByFile = new Map<string, Map<string, ExportInfo>>();
    const registeredNamesByFile = new Map<string, Set<string>>();
    const registeredFiles = new Set<string>();
    const namedReExports: Array<{
        file: string;
        exportedName: string;
        origName: string;
        target: string;
    }> = [];
    const usedKeys = new Set<string>();
    const namespaceUsedFiles = new Set<string>();
    const reExportEdges = new Map<string, Set<string>>();
    const namespaceReExportEdges = new Map<string, Set<string>>();
    const starReExports = new Map<string, Set<string>>();

    const addToMapSet = (
        map: Map<string, Set<string>>,
        key: string,
        value: string,
    ) => {
        const existing = map.get(key);
        if (existing) existing.add(value);
        else map.set(key, new Set([value]));
    };
    const markUsed = (importer: string, target: string, name: string) => {
        if (target !== importer) usedKeys.add(keyOf(target, name));
    };
    const markNamespaceUsed = (importer: string, target: string) => {
        if (target !== importer) namespaceUsedFiles.add(target);
    };

    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: absoluteFiles });
        for (const [index, path] of absoluteFiles.entries()) {
            const file = files[index] ?? path;
            let project = snapshot.getDefaultProjectForFile(path);
            let source = project?.program.getSourceFile(path);
            if (!source)
                for (const candidateProject of snapshot.getProjects()) {
                    source = candidateProject.program.getSourceFile(path);
                    if (source) {
                        project = candidateProject;
                        break;
                    }
                }
            if (!source || !project) throw new Error(`Cannot parse ${file}`);

            directExportsByFile.set(file, collectDirectExports(source));
            const registeredNames = registeredExportNames(source);
            if (registeredNames.size) {
                registeredNamesByFile.set(file, registeredNames);
                registeredFiles.add(file);
            }

            const visit = (node: ts.Node) => {
                if (
                    ts.isImportDeclaration(node) &&
                    ts.isStringLiteral(node.moduleSpecifier)
                ) {
                    const target = resolveSpecifier(
                        file,
                        node.moduleSpecifier.text,
                        fileSet,
                    );
                    if (target) {
                        const clause = node.importClause;
                        if (clause?.name) markUsed(file, target, "default");
                        const bindings = clause?.namedBindings;
                        if (bindings && ts.isNamedImports(bindings))
                            for (const element of bindings.elements)
                                markUsed(
                                    file,
                                    target,
                                    (element.propertyName ?? element.name).text,
                                );
                        else if (bindings && ts.isNamespaceImport(bindings))
                            markNamespaceUsed(file, target);
                    }
                } else if (
                    ts.isExportDeclaration(node) &&
                    node.moduleSpecifier &&
                    ts.isStringLiteral(node.moduleSpecifier)
                ) {
                    const target = resolveSpecifier(
                        file,
                        node.moduleSpecifier.text,
                        fileSet,
                    );
                    if (target && target !== file) {
                        const clause = node.exportClause;
                        if (!clause) {
                            addToMapSet(starReExports, file, target);
                        } else if (ts.isNamespaceExport(clause)) {
                            addToMapSet(
                                namespaceReExportEdges,
                                keyOf(file, clause.name.text),
                                target,
                            );
                        } else if (ts.isNamedExports(clause)) {
                            for (const element of clause.elements) {
                                const origName = (
                                    element.propertyName ?? element.name
                                ).text;
                                addToMapSet(
                                    reExportEdges,
                                    keyOf(file, element.name.text),
                                    keyOf(target, origName),
                                );
                                if (!element.isTypeOnly && !node.isTypeOnly)
                                    namedReExports.push({
                                        file,
                                        exportedName: element.name.text,
                                        origName,
                                        target,
                                    });
                            }
                        }
                    }
                } else if (
                    ts.isImportEqualsDeclaration(node) &&
                    ts.isExternalModuleReference(node.moduleReference) &&
                    ts.isStringLiteral(node.moduleReference.expression)
                ) {
                    const target = resolveSpecifier(
                        file,
                        node.moduleReference.expression.text,
                        fileSet,
                    );
                    if (target) markNamespaceUsed(file, target);
                } else if (ts.isImportTypeNode(node)) {
                    const argument = node.argument;
                    if (
                        ts.isLiteralTypeNode(argument) &&
                        ts.isStringLiteral(argument.literal)
                    ) {
                        const target = resolveSpecifier(
                            file,
                            argument.literal.text,
                            fileSet,
                        );
                        if (target && target !== file) {
                            let qualifier = node.qualifier;
                            while (qualifier && ts.isQualifiedName(qualifier))
                                qualifier = qualifier.left;
                            if (qualifier && ts.isIdentifier(qualifier))
                                markUsed(file, target, qualifier.text);
                            else markNamespaceUsed(file, target);
                        }
                    }
                } else if (
                    ts.isCallExpression(node) &&
                    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                        (ts.isIdentifier(node.expression) &&
                            node.expression.text === "require"))
                ) {
                    const [specifier] = node.arguments;
                    if (specifier && ts.isStringLiteral(specifier)) {
                        const target = resolveSpecifier(
                            file,
                            specifier.text,
                            fileSet,
                        );
                        if (target) markNamespaceUsed(file, target);
                    }
                }
                node.forEachChild(visit);
            };
            visit(source);
        }
    } finally {
        api.close();
    }

    // A file re-exporting a registered function also exports a registered
    // function, so it is consumed dynamically through the generated API too.
    let registeredChanged = true;
    while (registeredChanged) {
        registeredChanged = false;
        const markRegistered = (file: string, name: string) => {
            const names = registeredNamesByFile.get(file) ?? new Set<string>();
            if (!names.has(name)) {
                names.add(name);
                registeredNamesByFile.set(file, names);
                registeredFiles.add(file);
                registeredChanged = true;
            }
        };
        for (const reExport of namedReExports)
            if (
                registeredNamesByFile
                    .get(reExport.target)
                    ?.has(reExport.origName)
            )
                markRegistered(reExport.file, reExport.exportedName);
        for (const [file, targets] of starReExports)
            for (const target of targets)
                for (const name of registeredNamesByFile.get(target) ?? [])
                    markRegistered(file, name);
        for (const [key, targets] of namespaceReExportEdges) {
            const separator = key.indexOf(KEY_SEPARATOR);
            const file = key.slice(0, separator);
            const name = key.slice(separator + 1);
            if ([...targets].some((target) => registeredFiles.has(target)))
                markRegistered(file, name);
        }
    }

    const keyQueue = [...usedKeys];
    const namespaceQueue = [...namespaceUsedFiles];
    let keyIndex = 0;
    let namespaceIndex = 0;
    const propagateKey = (key: string) => {
        if (!usedKeys.has(key)) {
            usedKeys.add(key);
            keyQueue.push(key);
        }
    };
    const propagateNamespace = (target: string) => {
        if (!namespaceUsedFiles.has(target)) {
            namespaceUsedFiles.add(target);
            namespaceQueue.push(target);
        }
    };
    while (
        keyIndex < keyQueue.length ||
        namespaceIndex < namespaceQueue.length
    ) {
        while (keyIndex < keyQueue.length) {
            const key = keyQueue[keyIndex++] ?? "";
            const separator = key.indexOf(KEY_SEPARATOR);
            const file = key.slice(0, separator);
            const name = key.slice(separator + 1);
            for (const target of reExportEdges.get(key) ?? [])
                propagateKey(target);
            for (const target of namespaceReExportEdges.get(key) ?? [])
                propagateNamespace(target);
            if (name !== "default" && !directExportsByFile.get(file)?.has(name))
                for (const target of starReExports.get(file) ?? [])
                    propagateKey(keyOf(target, name));
        }
        while (namespaceIndex < namespaceQueue.length) {
            const target = namespaceQueue[namespaceIndex++] ?? "";
            for (const name of directExportsByFile.get(target)?.keys() ?? [])
                propagateKey(keyOf(target, name));
            for (const starTarget of starReExports.get(target) ?? [])
                propagateNamespace(starTarget);
        }
    }

    const findings: UnusedExport[] = [];
    const matchedAllowlist = new Set<string>();
    for (const file of files) {
        if (!isTargetFile(file) || registeredFiles.has(file)) continue;
        for (const info of directExportsByFile.get(file)?.values() ?? []) {
            const allowKey = `${file}:${info.name}`;
            const unused = !usedKeys.has(keyOf(file, info.name));
            if (unused) {
                if (TEST_ONLY_ALLOWLIST.has(allowKey))
                    matchedAllowlist.add(allowKey);
                else findings.push({ file, line: info.line, name: info.name });
            } else if (TEST_ONLY_ALLOWLIST.has(allowKey)) {
                matchedAllowlist.add(allowKey);
                findings.push({
                    file,
                    line: info.line,
                    name: info.name,
                    rule: "stale-allowlist",
                });
            }
        }
    }
    for (const allowKey of TEST_ONLY_ALLOWLIST) {
        if (matchedAllowlist.has(allowKey)) continue;
        const colon = allowKey.lastIndexOf(":");
        findings.push({
            file: allowKey.slice(0, colon),
            line: 1,
            name: allowKey.slice(colon + 1),
            rule: "stale-allowlist",
        });
    }
    findings.sort(
        (a, b) =>
            a.file.localeCompare(b.file) ||
            a.line - b.line ||
            a.name.localeCompare(b.name),
    );
    return findings;
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = checkUnusedExports(process.cwd());
    for (const finding of findings) {
        const rule = finding.rule ?? "unused-export";
        const detail =
            rule === "stale-allowlist"
                ? `${finding.name} is in TEST_ONLY_ALLOWLIST but is either used at runtime or no longer exported`
                : `${finding.name} is exported but never imported`;
        console.error(`${finding.file}:${finding.line} [${rule}] ${detail}`);
    }
    if (findings.length) process.exitCode = 1;
    else console.log("Unused export checks passed.");
}
