import { createHash } from "node:crypto";
import {
    existsSync,
    lstatSync,
    readdirSync,
    readFileSync,
    realpathSync,
    writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    formatSkillsForPrompt,
    loadSkills,
} from "@earendil-works/pi-coding-agent";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";
import {
    OPERATION_NAMES_FILE,
    operationNamesFromSource,
} from "./check-model-contracts.ts";

const argument = (name: string, fallback: string) => {
    const index = process.argv.indexOf(name);
    if (index < 0) return fallback;
    const value = process.argv[index + 1];
    if (!value || value.startsWith("--"))
        throw new Error(`Missing value for ${name}`);
    return value;
};
const root = resolve(argument("--root", "agent-skills"));
const output = resolve(
    argument("--output", "convex/integrations/agentSkillPackages.json"),
);
const id = argument("--package-id", "research-methods-v24");
if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid package identity");
/** Only packages bound by an active definition survive a sync. */
const retainedPackageIds = new Set([id]);
const virtualRoot = `/agent-skills/${id}/`;
const digest = (text: string) =>
    createHash("sha256").update(text).digest("hex");
const names = ["source-preparation", "workbench-framing"];
const resources: { path: string; content: string; hash: string }[] = [];

/**
 * Registered operation names for every definition bound to an authored skill,
 * discovered from the TypeScript AST. `node --experimental-strip-types`
 * cannot resolve `@convex/*` aliases at runtime, so (following
 * `scripts/check-agent-registry.ts`) the definitions are opened through the
 * TypeScript sync API project, which resolves the module graph including
 * `operationNames.ts` constants. Supports direct object literals,
 * `operationsRegistry([...])`, `defineOperation(...)` results,
 * `Object.fromEntries(Object.entries(...).filter(...))` spreads, and
 * computed keys bound to operation-name constants.
 */
function registeredOperationsBySkill(): {
    bound: Map<string, Set<string>>;
    canonical: readonly string[];
} {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const bindings = [
        {
            skill: "workbench-framing",
            variable: "workbenchDefinition",
            file: "convex/domain/workbenchAgent.ts",
        },
        {
            skill: "source-preparation",
            variable: "sourcesDefinition",
            file: "convex/domain/sourcesAgent.ts",
        },
    ];
    const api = new API({ cwd: repoRoot });
    try {
        const operationNamesFile = join(repoRoot, OPERATION_NAMES_FILE);
        const entryFiles = [
            operationNamesFile,
            ...bindings.map((binding) => join(repoRoot, binding.file)),
        ];
        const snapshot = api.updateSnapshot({ openFiles: entryFiles });
        const firstProject = snapshot.getDefaultProjectForFile(
            entryFiles[0] ?? "",
        );
        if (!firstProject)
            throw new Error(`Cannot parse ${entryFiles[0] ?? ""}`);
        type Project = NonNullable<typeof firstProject>;
        const projects: Project[] = [];
        const projectByFile = new Map<string, Project>();
        const sourceByFile = new Map<string, ts.SourceFile>();
        for (const file of entryFiles) {
            const project = snapshot.getDefaultProjectForFile(file);
            if (!project) throw new Error(`Cannot parse ${file}`);
            if (!projects.includes(project)) projects.push(project);
            for (const name of project.program.getSourceFileNames())
                projectByFile.set(name, project);
        }
        const sourceForFile = (fileName: string) => {
            let source = sourceByFile.get(fileName);
            if (!source) {
                source = projectByFile
                    .get(fileName)
                    ?.program.getSourceFile(fileName);
                if (source) sourceByFile.set(fileName, source);
            }
            return source;
        };
        const projectForNode = (node: ts.Node) =>
            projectByFile.get(node.getSourceFile().fileName) ?? projects[0];
        const unwrap = (node: ts.Node): ts.Node =>
            ts.isAsExpression(node) ||
            ts.isParenthesizedExpression(node) ||
            ts.isNonNullExpression(node) ||
            ts.isSatisfiesExpression(node)
                ? unwrap(node.expression)
                : node;
        type Resolved = {
            declaration: ts.Declaration;
            source: ts.SourceFile;
        };
        const localDeclaration = (
            source: ts.SourceFile,
            name: string,
        ): ts.Declaration | undefined => {
            for (const statement of source.statements) {
                if (!ts.isVariableStatement(statement)) continue;
                for (const declaration of statement.declarationList
                    .declarations)
                    if (
                        ts.isIdentifier(declaration.name) &&
                        declaration.name.text === name
                    )
                        return declaration;
            }
            return undefined;
        };
        const moduleFile = (
            specifier: string,
            from: ts.SourceFile,
        ): ts.SourceFile | undefined => {
            let base: string | undefined;
            if (specifier.startsWith("@convex/"))
                base = join(repoRoot, "convex", specifier.slice(8));
            else if (specifier.startsWith("@/"))
                base = join(repoRoot, specifier.slice(2));
            else if (specifier.startsWith("."))
                base = resolve(dirname(from.fileName), specifier);
            if (!base) return undefined;
            for (const candidate of [
                `${base}.ts`,
                `${base}.tsx`,
                `${base}.js`,
                `${base}.mts`,
                join(base, "index.ts"),
            ]) {
                const source = sourceForFile(candidate);
                if (source) return source;
            }
            return undefined;
        };
        const resolveVariable = (
            identifier: ts.Identifier,
        ): Resolved | undefined => {
            const source = identifier.getSourceFile();
            const project = projectForNode(identifier);
            const checker = project?.checker;
            let symbol = checker?.getSymbolAtLocation(identifier);
            const declarationsOf = (target: typeof symbol) =>
                (target?.declarations ?? [])
                    .map((handle) => handle.resolve(project))
                    .filter((node) => node !== undefined);
            let declarations = declarationsOf(symbol);
            if (
                symbol &&
                checker &&
                declarations.some(
                    (declaration) =>
                        ts.isImportSpecifier(declaration) ||
                        ts.isImportClause(declaration) ||
                        ts.isNamespaceImport(declaration) ||
                        ts.isNamespaceExport(declaration) ||
                        ts.isExportSpecifier(declaration),
                )
            ) {
                const aliased = checker.getAliasedSymbol(symbol);
                if (aliased && !checker.isUnknownSymbol(aliased)) {
                    symbol = aliased;
                    declarations = declarationsOf(symbol);
                }
            }
            for (const declaration of declarations)
                if (
                    ts.isVariableDeclaration(declaration) ||
                    ts.isPropertyAssignment(declaration)
                )
                    return {
                        declaration,
                        source: declaration.getSourceFile(),
                    };
            const local = localDeclaration(source, identifier.text);
            if (local) return { declaration: local, source };
            for (const statement of source.statements) {
                if (!ts.isImportDeclaration(statement)) continue;
                const specifier = statement.moduleSpecifier;
                if (!ts.isStringLiteral(specifier)) continue;
                const bindingsNode = statement.importClause?.namedBindings;
                if (!bindingsNode || !ts.isNamedImports(bindingsNode)) continue;
                for (const element of bindingsNode.elements) {
                    if (element.name.text !== identifier.text) continue;
                    const target = moduleFile(specifier.text, source);
                    const imported = target
                        ? localDeclaration(
                              target,
                              element.propertyName?.text ?? element.name.text,
                          )
                        : undefined;
                    if (target && imported)
                        return { declaration: imported, source: target };
                }
            }
            return undefined;
        };
        const resolveString = (
            node: ts.Node | undefined,
        ): string | undefined => {
            if (!node) return undefined;
            const value = unwrap(node);
            if (
                ts.isStringLiteral(value) ||
                ts.isNoSubstitutionTemplateLiteral(value)
            )
                return value.text;
            if (ts.isIdentifier(value)) {
                const resolved = resolveVariable(value);
                const declaration = resolved?.declaration;
                if (
                    declaration &&
                    (ts.isVariableDeclaration(declaration) ||
                        ts.isPropertyAssignment(declaration))
                )
                    return resolveString(declaration.initializer);
            }
            return undefined;
        };
        const calleeName = (call: ts.CallExpression): string => {
            const callee = unwrap(call.expression);
            if (ts.isIdentifier(callee)) return callee.text;
            if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
            return "";
        };
        const excludedByFilter = (call: ts.CallExpression): Set<string> => {
            const excluded = new Set<string>();
            const parents = new Map<ts.Node, ts.Node>();
            const isNegated = (node: ts.Node): boolean => {
                let current = parents.get(node);
                while (current && ts.isParenthesizedExpression(current))
                    current = parents.get(current);
                return (
                    !!current &&
                    ts.isPrefixUnaryExpression(current) &&
                    current.operator === ts.SyntaxKind.ExclamationToken
                );
            };
            const visit = (node: ts.Node, parent?: ts.Node) => {
                if (parent) parents.set(node, parent);
                if (
                    ts.isBinaryExpression(node) &&
                    (node.operatorToken.kind ===
                        ts.SyntaxKind.ExclamationEqualsToken ||
                        node.operatorToken.kind ===
                            ts.SyntaxKind.ExclamationEqualsEqualsToken)
                ) {
                    for (const side of [node.left, node.right]) {
                        const name = resolveString(side);
                        if (name) excluded.add(name);
                    }
                }
                if (ts.isCallExpression(node) && isNegated(node)) {
                    const expr = unwrap(node.expression);
                    if (
                        ts.isPropertyAccessExpression(expr) &&
                        expr.name.text === "includes"
                    ) {
                        const receiver = unwrap(expr.expression);
                        const arrayNode = ts.isArrayLiteralExpression(receiver)
                            ? receiver
                            : ts.isIdentifier(receiver)
                              ? (() => {
                                    const decl =
                                        resolveVariable(receiver)?.declaration;
                                    const init =
                                        decl &&
                                        (ts.isVariableDeclaration(decl) ||
                                            ts.isPropertyAssignment(decl)) &&
                                        decl.initializer
                                            ? unwrap(decl.initializer)
                                            : undefined;
                                    return init &&
                                        ts.isArrayLiteralExpression(init)
                                        ? init
                                        : undefined;
                                })()
                              : undefined;
                        if (arrayNode)
                            for (const element of arrayNode.elements) {
                                const name = resolveString(element);
                                if (name) excluded.add(name);
                            }
                    }
                }
                node.forEachChild((child) => visit(child, node));
            };
            visit(call);
            return excluded;
        };
        const opsFromExpression = (
            node: ts.Node,
            state: { seen: Set<string>; depth: number },
        ): Set<string> => {
            if (state.depth > 40)
                throw new Error("Operation discovery exceeded its depth bound");
            const next = {
                seen: state.seen,
                depth: state.depth + 1,
            };
            const value = unwrap(node);
            if (ts.isObjectLiteralExpression(value)) {
                const result = new Set<string>();
                for (const property of value.properties) {
                    if (ts.isPropertyAssignment(property)) {
                        const key = property.name;
                        let name: string | undefined;
                        if (ts.isComputedPropertyName(key))
                            name = resolveString(key.expression);
                        else if (
                            ts.isIdentifier(key) ||
                            ts.isStringLiteral(key) ||
                            ts.isNumericLiteral(key)
                        )
                            name = key.text;
                        if (!name)
                            throw new Error(
                                `Unsupported computed operation name in ${value.getSourceFile().fileName}`,
                            );
                        result.add(name);
                    } else if (ts.isShorthandPropertyAssignment(property)) {
                        if (ts.isIdentifier(property.name))
                            result.add(property.name.text);
                    } else if (ts.isSpreadAssignment(property)) {
                        for (const name of opsFromExpression(
                            property.expression,
                            next,
                        ))
                            result.add(name);
                    }
                }
                return result;
            }
            if (ts.isArrayLiteralExpression(value)) {
                const result = new Set<string>();
                for (const element of value.elements)
                    for (const name of opsFromOperationElement(element, next))
                        result.add(name);
                return result;
            }
            if (ts.isCallExpression(value)) {
                const callee = calleeName(value);
                if (callee === "defineOperation") {
                    const name = resolveString(value.arguments[0]);
                    if (!name)
                        throw new Error(
                            `Unresolvable defineOperation name in ${value.getSourceFile().fileName}`,
                        );
                    return new Set([name]);
                }
                if (callee === "operationsRegistry") {
                    const registry = value.arguments[0];
                    if (!registry)
                        throw new Error(
                            "operationsRegistry call without operations",
                        );
                    return opsFromExpression(registry, next);
                }
                if (callee === "fromEntries") {
                    const entriesCall = value.arguments[0]
                        ? unwrap(value.arguments[0])
                        : undefined;
                    if (!entriesCall || !ts.isCallExpression(entriesCall))
                        throw new Error(
                            `Unsupported Object.fromEntries operations in ${value.getSourceFile().fileName}`,
                        );
                    const entriesCallee = calleeName(entriesCall);
                    let base: ts.Node | undefined;
                    let excluded = new Set<string>();
                    if (entriesCallee === "entries") {
                        base = entriesCall.arguments[0];
                    } else if (entriesCallee === "filter") {
                        const filtered = unwrap(entriesCall.expression);
                        const inner = ts.isPropertyAccessExpression(filtered)
                            ? unwrap(filtered.expression)
                            : undefined;
                        if (!inner || !ts.isCallExpression(inner))
                            throw new Error(
                                `Unsupported Object.fromEntries filter in ${value.getSourceFile().fileName}`,
                            );
                        base = inner.arguments[0];
                        excluded = excludedByFilter(entriesCall);
                    }
                    if (!base)
                        throw new Error(
                            `Unsupported Object.fromEntries operations in ${value.getSourceFile().fileName}`,
                        );
                    const result = opsFromExpression(base, next);
                    for (const name of excluded) result.delete(name);
                    return result;
                }
                throw new Error(
                    `Unsupported operations expression ${callee || "(anonymous)"} in ${value.getSourceFile().fileName}`,
                );
            }
            if (ts.isIdentifier(value)) {
                const resolved = resolveVariable(value);
                const declaration = resolved?.declaration;
                if (
                    declaration &&
                    (ts.isVariableDeclaration(declaration) ||
                        ts.isPropertyAssignment(declaration)) &&
                    declaration.initializer
                ) {
                    const key = `${declaration.getSourceFile().fileName}:${declaration.name.getText()}`;
                    if (state.seen.has(key)) return new Set();
                    return opsFromExpression(declaration.initializer, {
                        seen: new Set([...state.seen, key]),
                        depth: next.depth,
                    });
                }
            }
            throw new Error(
                `Unsupported operations expression in ${value.getSourceFile().fileName}`,
            );
        };
        const opsFromOperationElement = (
            node: ts.Node,
            state: { seen: Set<string>; depth: number },
        ): Set<string> => {
            const value = unwrap(node);
            if (ts.isSpreadElement(value))
                return opsFromExpression(value.expression, state);
            if (ts.isStringLiteral(value)) return new Set([value.text]);
            if (
                ts.isCallExpression(value) &&
                calleeName(value) === "defineOperation"
            ) {
                const name = resolveString(value.arguments[0]);
                if (!name)
                    throw new Error(
                        `Unresolvable defineOperation name in ${value.getSourceFile().fileName}`,
                    );
                return new Set([name]);
            }
            if (ts.isObjectLiteralExpression(value)) {
                for (const property of value.properties)
                    if (
                        ts.isPropertyAssignment(property) &&
                        property.name.getText() === "name"
                    ) {
                        const name = resolveString(property.initializer);
                        if (name) return new Set([name]);
                    }
                throw new Error(
                    `Operation object without a resolvable name in ${value.getSourceFile().fileName}`,
                );
            }
            if (ts.isIdentifier(value)) {
                const resolved = resolveVariable(value);
                const declaration = resolved?.declaration;
                if (
                    declaration &&
                    (ts.isVariableDeclaration(declaration) ||
                        ts.isPropertyAssignment(declaration)) &&
                    declaration.initializer
                ) {
                    const initializer = unwrap(declaration.initializer);
                    if (
                        ts.isCallExpression(initializer) &&
                        calleeName(initializer) === "defineOperation"
                    ) {
                        const name = resolveString(initializer.arguments[0]);
                        if (name) return new Set([name]);
                    } else if (ts.isObjectLiteralExpression(initializer)) {
                        return opsFromOperationElement(initializer, state);
                    } else {
                        return opsFromExpression(initializer, state);
                    }
                }
            }
            throw new Error(
                `Unsupported operation element in ${value.getSourceFile().fileName}`,
            );
        };
        const result = new Map<string, Set<string>>();
        for (const binding of bindings) {
            const file = join(repoRoot, binding.file);
            const source = sourceForFile(file);
            if (!source) throw new Error(`Cannot parse ${file}`);
            const declaration = localDeclaration(source, binding.variable);
            if (!declaration || !ts.isVariableDeclaration(declaration))
                throw new Error(
                    `Cannot find ${binding.variable} in ${binding.file}`,
                );
            const definitionObject = declaration.initializer
                ? unwrap(declaration.initializer)
                : undefined;
            if (
                !definitionObject ||
                !ts.isObjectLiteralExpression(definitionObject)
            )
                throw new Error(
                    `Definition ${binding.variable} in ${binding.file} is not an object literal`,
                );
            const operationsProperty = definitionObject.properties.find(
                (property): property is ts.PropertyAssignment =>
                    ts.isPropertyAssignment(property) &&
                    property.name.getText() === "operations",
            );
            if (!operationsProperty)
                throw new Error(
                    `Definition ${binding.variable} in ${binding.file} has no operations`,
                );
            const operations = opsFromExpression(
                operationsProperty.initializer,
                { seen: new Set(), depth: 0 },
            );
            if (!operations.size)
                throw new Error(
                    `No registered operations discovered for ${binding.variable}`,
                );
            result.set(binding.skill, operations);
        }
        const operationNamesSource = sourceForFile(operationNamesFile);
        if (!operationNamesSource)
            throw new Error(
                `Cannot resolve operation names from ${OPERATION_NAMES_FILE}`,
            );
        return {
            bound: result,
            canonical: operationNamesFromSource(operationNamesSource),
        };
    } finally {
        api.close();
    }
}

/** Operation sets an authored skill resource may reference; supplied explicitly by tests, discovered lazily by the CLI. */
export type AuthoredSets = {
    root?: string;
    bound: ReadonlyMap<string, ReadonlySet<string>>;
    shared: ReadonlySet<string>;
    all: ReadonlySet<string>;
    /** Names some skill marks as contract names; formatting one as code without its marker is refused. */
    fieldNames: ReadonlySet<string>;
};

/** A name the agent meets in its state, in an operation's input or in an operation's result. */
export type ContractMarker = {
    text: string;
    source: "state" | "input" | "result";
    /** Absent for state, whose path starts at the domain observation. */
    operation?: string;
    path: string[];
    value?: string;
};

const CONTRACT_MARKER =
    /\{\{(state|input|result):([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)(?:=([A-Za-z0-9_]+))?\}\}/g;

/** Reads the contract markers of a skill; `skill-contract-markers.test.ts` checks them against the real contracts. */
export function contractMarkers(content: string): ContractMarker[] {
    return [...content.matchAll(CONTRACT_MARKER)].map((match) => {
        const source = match[1] as ContractMarker["source"];
        const names = (match[2] ?? "").split(".");
        return {
            text: match[0],
            source,
            ...(source === "state" ? {} : { operation: names.shift() }),
            path: names,
            ...(match[3] ? { value: match[3] } : {}),
        };
    });
}

function renderedName({ path, value }: ContractMarker) {
    return value ?? path.at(-1) ?? "";
}

function authoredFieldNames() {
    return new Set(
        readdirSync(root, { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
            .flatMap((entry) =>
                contractMarkers(
                    readFileSync(join(entry.parentPath, entry.name), "utf8"),
                ).map(renderedName),
            ),
    );
}

let discoveredSets: Omit<AuthoredSets, "root"> | undefined;

/** Registered operations per bound skill, plus their union and intersection, discovered once from the definitions. */
function defaultAuthoredSets(): Omit<AuthoredSets, "root"> {
    if (discoveredSets) return discoveredSets;
    const { bound, canonical } = registeredOperationsBySkill();
    const all = new Set<string>(canonical);
    for (const operations of bound.values())
        for (const name of operations) all.add(name);
    const shared = new Set<string>();
    const sets = [...bound.values()];
    if (sets.length)
        for (const name of sets[0] ?? [])
            if (sets.every((operations) => operations.has(name)))
                shared.add(name);
    discoveredSets = { bound, shared, all, fieldNames: authoredFieldNames() };
    return discoveredSets;
}

/**
 * Validates one authored skill resource and resolves its `{{tool:<name>}}`
 * and contract markers to the bare names the agent meets. Pure when `sets` is supplied: it reads no
 * files and mutates nothing, so tests can import it without running the CLI.
 */
export function authoredContent(
    content: string,
    authoredPath: string,
    sets?: AuthoredSets,
): string {
    const fallback =
        sets?.bound && sets.shared && sets.all && sets.fieldNames
            ? undefined
            : defaultAuthoredSets();
    const bound = sets?.bound ?? fallback?.bound ?? new Map();
    const shared = sets?.shared ?? fallback?.shared ?? new Set();
    const all = sets?.all ?? fallback?.all ?? new Set();
    const fieldNames =
        sets?.fieldNames ?? fallback?.fieldNames ?? new Set<string>();
    const baseRoot = sets?.root ?? root;
    const relativePath = (
        isAbsolute(authoredPath)
            ? relative(baseRoot, authoredPath)
            : authoredPath
    )
        .split(sep)
        .join("/");
    const allowed = relativePath.startsWith("references/")
        ? shared
        : bound.get(relativePath.split("/")[0] ?? "");
    if (!allowed)
        throw new Error(
            `Authored skill resource outside a bound skill: ${authoredPath}`,
        );
    const markerPattern = /\{\{tool:([a-z0-9_]+)\}\}/g;
    const markers = [...content.matchAll(markerPattern)];
    if (content.split("{{tool:").length - 1 !== markers.length)
        throw new Error(`Malformed {{tool:...}} marker in ${authoredPath}`);
    for (const marker of markers) {
        const name = marker[1] ?? "";
        if (!allowed.has(name))
            throw new Error(
                `${authoredPath}: {{tool:${name}}} is not a registered operation for every definition bound to this skill`,
            );
    }
    const contracts = contractMarkers(content);
    for (const { text, operation } of contracts)
        if (operation && !allowed.has(operation))
            throw new Error(
                `${authoredPath}: ${text} names ${operation}, which is not a registered operation for every definition bound to this skill`,
            );
    const withoutMarkers = content
        .replace(/\{\{tool:[a-z0-9_]+\}\}/g, "")
        .replace(CONTRACT_MARKER, "");
    if (/\{\{|\}\}/.test(withoutMarkers))
        throw new Error(`Malformed marker in ${authoredPath}`);
    const readPatterns = [/`read`/, /\bread tool\b/];
    for (const name of all)
        if (
            name === "read"
                ? readPatterns.some((pattern) => pattern.test(withoutMarkers))
                : new RegExp(`\\b${name}\\b`).test(withoutMarkers)
        )
            throw new Error(
                `${authoredPath}: raw operation name ${name}; use {{tool:${name}}}`,
            );
    const rawName =
        /\b[a-z][a-z0-9]*(?:[A-Z]|_[a-z0-9])\w*/.exec(withoutMarkers)?.[0] ??
        [...withoutMarkers.matchAll(/`([^`\n]+)`/g)]
            .map((match) => match[1] ?? "")
            .find((name) => fieldNames.has(name));
    if (rawName)
        throw new Error(
            `${authoredPath}: raw contract name ${rawName}; use a {{state:...}}, {{input:...}} or {{result:...}} marker with its full path`,
        );
    let rendered = content.replace(/\{\{tool:([a-z0-9_]+)\}\}/g, "$1");
    for (const marker of contracts)
        rendered = rendered.replaceAll(marker.text, renderedName(marker));
    return rendered;
}

function collect(directory: string) {
    const contained = relative(realpathSync(root), realpathSync(directory));
    if (
        lstatSync(root).isSymbolicLink() ||
        lstatSync(directory).isSymbolicLink() ||
        contained === ".." ||
        contained.startsWith(`..${sep}`) ||
        isAbsolute(contained)
    )
        throw new Error(
            `Resource directory escapes authored root: ${directory}`,
        );
    for (const entry of readdirSync(directory).sort()) {
        const path = join(directory, entry);
        if (lstatSync(path).isSymbolicLink())
            throw new Error(`Symlinks are not admitted: ${path}`);
        if (lstatSync(path).isDirectory()) collect(path);
        else {
            if (!path.endsWith(".md"))
                throw new Error(`Non-Markdown resource: ${path}`);
            const content = authoredContent(readFileSync(path, "utf8"), path);
            resources.push({
                path: virtualRoot + relative(root, path),
                content,
                hash: digest(content),
            });
        }
    }
}
if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    for (const name of [...names, "references"]) collect(join(root, name));
    resources.sort((a, b) => a.path.localeCompare(b.path));
    for (const resource of resources)
        for (const match of resource.content.matchAll(
            /\[[^\]]*\]\(([^)]+)\)/g,
        )) {
            const target = match[1]?.split("#")[0];
            if (!target || /^[a-z]+:/i.test(target)) continue;
            const path = resolve(dirname(resource.path), target);
            if (
                isAbsolute(target) ||
                !resources.some((item) => item.path === path)
            )
                throw new Error(`Unadmitted reference: ${target}`);
        }
    const discovered = loadSkills({
        cwd: root,
        agentDir: root,
        skillPaths: names.map((name) => join(root, name)),
        includeDefaults: false,
    });
    if (
        discovered.diagnostics.length ||
        discovered.skills.length !== 2 ||
        new Set(discovered.skills.map((skill) => skill.name)).size !== 2
    )
        throw new Error(
            `Invalid native skill metadata: ${JSON.stringify(discovered.diagnostics)}`,
        );
    const skills = Object.fromEntries(
        names.map((name) => {
            const skill = discovered.skills.find((item) => item.name === name);
            if (
                !skill ||
                realpathSync(skill.baseDir) !== realpathSync(join(root, name))
            )
                throw new Error(`Missing native skill ${name}`);
            return [
                name,
                {
                    catalogue: formatSkillsForPrompt(
                        [
                            {
                                ...skill,
                                filePath: `${virtualRoot}${name}/SKILL.md`,
                                baseDir: `${virtualRoot}${name}`,
                            },
                        ],
                        "read",
                    ),
                    paths: resources
                        .filter(
                            (item) =>
                                item.path.startsWith(
                                    `${virtualRoot}${name}/`,
                                ) ||
                                item.path.startsWith(
                                    `${virtualRoot}references/`,
                                ),
                        )
                        .map((item) => item.path),
                },
            ];
        }),
    );
    const content = { id, skills, resources };
    const pkg = { ...content, hash: digest(JSON.stringify(content)) };
    const existing = existsSync(output)
        ? JSON.parse(readFileSync(output, "utf8"))
        : { formatVersion: 1, packages: [] };
    if (existing.formatVersion !== 1)
        throw new Error("Unsupported package format");
    const packages: { id: string }[] = existing.packages.filter(
        (item: { id: string }) => retainedPackageIds.has(item.id),
    );
    const retained = packages.find((item) => item.id === id);
    if (retained && JSON.stringify(retained) !== JSON.stringify(pkg))
        throw new Error("Immutable package changed; select a new package ID");
    const result = `${JSON.stringify(
        {
            formatVersion: 1,
            packages: retained ? packages : [...packages, pkg],
        },
        null,
        4,
    )}\n`;
    if (process.argv.includes("--check")) {
        if (!existsSync(output) || readFileSync(output, "utf8") !== result)
            throw new Error("Skill packages are stale");
    } else writeFileSync(output, result);
}
