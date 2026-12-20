import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

export type TempRootBypassFinding = {
    path: string;
    line: number;
    rule: string;
    message: string;
};

const SCANNED_DIRECTORIES = [
    "src/__tests__",
    "e2e",
    "services/playwright-browser/src",
];
const SCANNED_FILES = [
    "playwright.config.ts",
    "playwright.harness.config.ts",
    "playwright.utility.config.ts",
    "playwright.evidence-preservation.config.ts",
    "playwright.retrieval.config.ts",
    "workbench-ui.playwright.config.ts",
    "vitest.config.ts",
    "vitest.live.config.ts",
    "services/playwright-browser/vitest.config.ts",
    "scripts/local-dev.ts",
];
const SOURCE_EXTENSIONS = new Set([
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
]);
/** The single module allowed to read and repoint the temp environment variables. */
const MECHANISM_OWNER = "src/__tests__/setup/test-temp-root.ts";
/** The mechanism's own regression tests, which must read the temp environment to verify it. */
const ENV_EXEMPT_FILES = new Set([
    MECHANISM_OWNER,
    "src/__tests__/config/test-temp-root.test.ts",
    "src/__tests__/config/test-temp-root.test.mjs",
]);
const TEMP_ENV_NAMES = new Set(["TMPDIR", "TEMP", "TMP"]);
const SCRIPT_TEMP_ENV = /(?:^|\s)(?:TMPDIR|TEMP|TMP)=/;
const MKDTEMP_NAMES = new Set(["mkdtemp", "mkdtempSync"]);
const PATH_PROPAGATORS = new Set(["join", "resolve", "dirname"]);

function isSystemTempPath(text: string): boolean {
    return (
        text === "/tmp" ||
        text.startsWith("/tmp/") ||
        text === "/var/tmp" ||
        text.startsWith("/var/tmp/")
    );
}

function unwrap(node: ts.Node): ts.Node {
    return ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
        ? unwrap(node.expression)
        : node;
}

/** Flag test scripts that force the temp environment back to a shared directory. */
export function findPackageScriptBypasses(
    scripts: Readonly<Record<string, string>>,
): readonly TempRootBypassFinding[] {
    const findings: TempRootBypassFinding[] = [];
    for (const [name, command] of Object.entries(scripts)) {
        if (!name.startsWith("test") || !SCRIPT_TEMP_ENV.test(command))
            continue;
        findings.push({
            path: "package.json",
            line: 1,
            rule: "script-temp-env",
            message: `Script "${name}" forces TMPDIR/TEMP/TMP; the per-run root owned by the test global setup must decide the temp directory`,
        });
    }
    return findings;
}

function collectScannedFiles(root: string): string[] {
    const files = new Set<string>();
    const walk = (directory: string) => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (entry.name === "node_modules") continue;
            const path = join(directory, entry.name);
            if (entry.isDirectory()) walk(path);
            else if (SOURCE_EXTENSIONS.has(path.slice(path.lastIndexOf("."))))
                files.add(path);
        }
    };
    for (const directory of SCANNED_DIRECTORIES) {
        const absolute = join(root, directory);
        if (existsSync(absolute)) walk(absolute);
    }
    for (const file of SCANNED_FILES) {
        const absolute = join(root, file);
        if (existsSync(absolute)) files.add(absolute);
    }
    return [...files].sort();
}

type ImportBindings = {
    /** Declaring identifiers of local bindings to `tmpdir` from the OS module. */
    tmpdirLocals: Set<ts.Identifier>;
    /** Local names bound to `mkdtemp`/`mkdtempSync` from the FS module. */
    mkdtempLocals: Set<string>;
    /** Local names bound to path propagators from the path module. */
    pathLocals: Set<string>;
    /** Declaring identifiers of OS module namespace or default imports. */
    osNamespaces: Set<ts.Identifier>;
    importedElsewhere: Set<string>;
};

function importBindings(source: ts.SourceFile): ImportBindings {
    const bindings: ImportBindings = {
        tmpdirLocals: new Set(),
        mkdtempLocals: new Set(),
        pathLocals: new Set(),
        osNamespaces: new Set(),
        importedElsewhere: new Set(),
    };
    const moduleOf = (specifier: string) =>
        specifier === "node:os" || specifier === "os"
            ? "os"
            : specifier === "node:fs" || specifier === "fs"
              ? "fs"
              : specifier === "node:path" || specifier === "path"
                ? "path"
                : undefined;
    for (const statement of source.statements) {
        if (
            !ts.isImportDeclaration(statement) ||
            !ts.isStringLiteral(statement.moduleSpecifier)
        )
            continue;
        const kind = moduleOf(statement.moduleSpecifier.text);
        const clause = statement.importClause;
        if (!clause) continue;
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named)) {
            if (kind === "os") bindings.osNamespaces.add(named.name);
            else bindings.importedElsewhere.add(named.name.text);
        } else if (named && ts.isNamedImports(named)) {
            for (const element of named.elements) {
                const imported = (element.propertyName ?? element.name).text;
                const local = element.name.text;
                if (kind === "os" && imported === "tmpdir")
                    bindings.tmpdirLocals.add(element.name);
                else if (kind === "fs" && MKDTEMP_NAMES.has(imported))
                    bindings.mkdtempLocals.add(local);
                else if (kind === "path" && PATH_PROPAGATORS.has(imported))
                    bindings.pathLocals.add(local);
                else bindings.importedElsewhere.add(local);
            }
        }
        if (clause.name && kind === "os")
            bindings.osNamespaces.add(clause.name);
    }
    // Dynamic `const { tmpdir } = await import("node:os")` bindings.
    const collectDynamic = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isObjectBindingPattern(node.name) &&
            node.initializer
        ) {
            let initializer: ts.Node = unwrap(node.initializer);
            if (ts.isAwaitExpression(initializer))
                initializer = unwrap(initializer.expression);
            const firstArgument = ts.isCallExpression(initializer)
                ? initializer.arguments[0]
                : undefined;
            if (
                ts.isCallExpression(initializer) &&
                initializer.expression.kind === ts.SyntaxKind.ImportKeyword &&
                firstArgument !== undefined &&
                ts.isStringLiteral(firstArgument)
            ) {
                const kind = moduleOf(firstArgument.text);
                for (const element of node.name.elements) {
                    const nameNode = element.name;
                    if (!nameNode || !ts.isIdentifier(nameNode)) continue;
                    const local = nameNode.text;
                    const imported =
                        element.propertyName &&
                        ts.isIdentifier(element.propertyName)
                            ? element.propertyName.text
                            : local;
                    if (kind === "os" && imported === "tmpdir")
                        bindings.tmpdirLocals.add(nameNode);
                    else if (kind === "fs" && MKDTEMP_NAMES.has(imported))
                        bindings.mkdtempLocals.add(local);
                    else if (kind === "path" && PATH_PROPAGATORS.has(imported))
                        bindings.pathLocals.add(local);
                    else bindings.importedElsewhere.add(local);
                }
            }
        }
        node.forEachChild(collectDynamic);
    };
    collectDynamic(source);
    return bindings;
}

/** True for `tmpdir()` or `os.tmpdir()` whose callee resolves to the OS module import, not a same-named local. */
function isTmpdirCall(node: ts.Node, state: DerivationState): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee))
        return state.tmpdirBindings.has(state.identity(callee));
    if (ts.isPropertyAccessExpression(callee)) {
        const namespace = unwrap(callee.expression);
        return (
            callee.name.text === "tmpdir" &&
            ts.isIdentifier(namespace) &&
            state.osNamespaceBindings.has(state.identity(namespace))
        );
    }
    return false;
}

function isMkdtempCall(node: ts.Node, bindings: ImportBindings): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee))
        return (
            bindings.mkdtempLocals.has(callee.text) ||
            (MKDTEMP_NAMES.has(callee.text) &&
                !bindings.importedElsewhere.has(callee.text))
        );
    return (
        ts.isPropertyAccessExpression(callee) &&
        MKDTEMP_NAMES.has(callee.name.text)
    );
}

function isPathPropagatorCall(
    node: ts.Node,
    bindings: ImportBindings,
): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee)) return bindings.pathLocals.has(callee.text);
    return (
        ts.isPropertyAccessExpression(callee) &&
        PATH_PROPAGATORS.has(callee.name.text)
    );
}

/** The `Project.checker` symbol lookups used for scope-correct binding identity. */
type SymbolIdentityChecker = {
    getSymbolAtLocation(
        nodes: readonly ts.Node[],
    ): readonly ({ readonly id: number } | undefined)[];
    getShorthandAssignmentValueSymbol(
        node: ts.Node,
    ): { readonly id: number } | undefined;
};

type DerivationState = {
    /** Scope-correct binding identity of an identifier (its checker symbol). */
    identity: (node: ts.Identifier) => string;
    tmpdirBindings: ReadonlySet<string>;
    osNamespaceBindings: ReadonlySet<string>;
    /** Bindings whose every declaration and assignment in this file is derived. */
    vars: ReadonlySet<string>;
    /** `binding.property` keys whose every assignment in this file is derived (e.g. a fixture's `root`). */
    props: ReadonlySet<string>;
};

/** True when the expression's value is built from `tmpdir()` within this file. */
function isDerivedFromTmpdir(
    node: ts.Node,
    bindings: ImportBindings,
    state: DerivationState,
): boolean {
    node = unwrap(node);
    if (ts.isAwaitExpression(node))
        return isDerivedFromTmpdir(node.expression, bindings, state);
    if (ts.isIdentifier(node)) return state.vars.has(state.identity(node));
    if (ts.isPropertyAccessExpression(node)) {
        const receiver = unwrap(node.expression);
        return (
            ts.isIdentifier(receiver) &&
            state.props.has(`${state.identity(receiver)}.${node.name.text}`)
        );
    }
    if (ts.isCallExpression(node)) {
        if (isTmpdirCall(node, state)) return true;
        if (isMkdtempCall(node, bindings))
            return (
                node.arguments[0] !== undefined &&
                isDerivedFromTmpdir(node.arguments[0], bindings, state)
            );
        if (isPathPropagatorCall(node, bindings))
            return node.arguments.some((argument) =>
                isDerivedFromTmpdir(argument, bindings, state),
            );
        return false;
    }
    if (ts.isBinaryExpression(node))
        return (
            isDerivedFromTmpdir(node.left, bindings, state) &&
            isDerivedFromTmpdir(node.right, bindings, state)
        );
    if (ts.isTemplateExpression(node))
        return (
            node.templateSpans.length > 0 &&
            node.templateSpans.every((span) =>
                isDerivedFromTmpdir(span.expression, bindings, state),
            )
        );
    if (ts.isConditionalExpression(node))
        return (
            isDerivedFromTmpdir(node.whenTrue, bindings, state) &&
            isDerivedFromTmpdir(node.whenFalse, bindings, state)
        );
    return false;
}

type Initializers = ReadonlyMap<string, readonly ts.Node[]>;

/** Fold a same-file constant string expression; undefined when any part is not a literal. */
function foldString(
    node: ts.Node,
    initializers: Initializers,
    seen: ReadonlySet<string> = new Set(),
): string | undefined {
    node = unwrap(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
        return node.text;
    if (ts.isTemplateExpression(node)) {
        let folded = node.head.text;
        for (const span of node.templateSpans) {
            const part = foldString(span.expression, initializers, seen);
            if (part === undefined) return undefined;
            folded += part + span.literal.text;
        }
        return folded;
    }
    if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
        const left = foldString(node.left, initializers, seen);
        const right = foldString(node.right, initializers, seen);
        return left === undefined || right === undefined
            ? undefined
            : left + right;
    }
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
        for (const initializer of initializers.get(node.text) ?? []) {
            const folded = foldString(
                initializer,
                initializers,
                new Set([...seen, node.text]),
            );
            if (folded !== undefined) return folded;
        }
    }
    return undefined;
}

function checkSourceFile(
    root: string,
    file: string,
    source: ts.SourceFile,
    checker: SymbolIdentityChecker,
): TempRootBypassFinding[] {
    const path = relative(root, file).replaceAll("\\", "/");
    const bindings = importBindings(source);
    // Name-keyed initializers serve only constant folding of literal paths,
    // where matching any same-name constant can only add findings.
    const initializers = new Map<string, ts.Node[]>();
    const identifiers: ts.Identifier[] = [];
    const collectInitializers = (node: ts.Node) => {
        if (ts.isIdentifier(node)) identifiers.push(node);
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer
        ) {
            const existing = initializers.get(node.name.text) ?? [];
            existing.push(node.initializer);
            initializers.set(node.name.text, existing);
        }
        node.forEachChild(collectInitializers);
    };
    collectInitializers(source);
    const symbols = checker.getSymbolAtLocation(identifiers);
    const identities = new Map(
        identifiers.map((node, index) => [
            node,
            symbols[index]?.id.toString() ?? `unresolved:${node.text}`,
        ]),
    );
    // `{ root }` names the property symbol; its value is the local binding.
    for (const node of identifiers)
        if (ts.isShorthandPropertyAssignment(node.parent)) {
            const value = checker.getShorthandAssignmentValueSymbol(
                node.parent,
            );
            if (value) identities.set(node, value.id.toString());
        }
    const identity = (node: ts.Identifier) =>
        identities.get(node) ?? `unresolved:${node.text}`;
    // Every value a binding (or `binding.property`) can hold in this file.
    // Bindings with no recorded value (parameters, destructured names, loop
    // variables, imports) are never derived.
    const values = new Map<string, ts.Node[]>();
    const addValue = (key: string, value: ts.Node) => {
        const existing = values.get(key) ?? [];
        existing.push(value);
        values.set(key, existing);
    };
    // A call to a same-file function stands for every value it returns, so a
    // fixture factory such as `const f = fixture()` keeps its derived `root`.
    const functionReturns = new Map<string, ts.Node[]>();
    const collectFunctions = (node: ts.Node) => {
        if (ts.isFunctionDeclaration(node) && node.name && node.body) {
            const returns: ts.Node[] = [];
            const collectReturns = (child: ts.Node) => {
                if (ts.isReturnStatement(child))
                    returns.push(child.expression ?? child);
                if (
                    !ts.isFunctionDeclaration(child) &&
                    !ts.isFunctionExpression(child) &&
                    !ts.isArrowFunction(child) &&
                    !ts.isMethodDeclaration(child)
                )
                    child.forEachChild(collectReturns);
            };
            node.body.forEachChild(collectReturns);
            functionReturns.set(identity(node.name), returns);
        }
        node.forEachChild(collectFunctions);
    };
    collectFunctions(source);
    const addObjectValue = (
        binding: string,
        value: ts.Node,
        expanding: ReadonlySet<string> = new Set(),
    ) => {
        const call = unwrap(value);
        const callee = ts.isCallExpression(call)
            ? unwrap(call.expression)
            : undefined;
        const returns =
            callee && ts.isIdentifier(callee)
                ? functionReturns.get(identity(callee))
                : undefined;
        if (callee && ts.isIdentifier(callee) && returns) {
            const key = identity(callee);
            if (expanding.has(key)) addValue(binding, value);
            else
                for (const returned of returns)
                    addObjectValue(
                        binding,
                        returned,
                        new Set([...expanding, key]),
                    );
            return;
        }
        addValue(binding, value);
        const literal = unwrap(value);
        if (!ts.isObjectLiteralExpression(literal)) return;
        for (const property of literal.properties) {
            if (ts.isPropertyAssignment(property))
                addValue(
                    `${binding}.${property.name.getText(source).replaceAll(/["']/g, "")}`,
                    property.initializer,
                );
            else if (
                ts.isShorthandPropertyAssignment(property) &&
                ts.isIdentifier(property.name)
            )
                addValue(`${binding}.${property.name.text}`, property.name);
        }
    };
    const collectValues = (node: ts.Node) => {
        if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            node.initializer
        )
            addObjectValue(identity(node.name), node.initializer);
        else if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
            const target = unwrap(node.left);
            if (ts.isIdentifier(target))
                addObjectValue(identity(target), node.right);
            else if (ts.isPropertyAccessExpression(target)) {
                const receiver = unwrap(target.expression);
                if (ts.isIdentifier(receiver))
                    addValue(
                        `${identity(receiver)}.${target.name.text}`,
                        node.right,
                    );
            }
        }
        node.forEachChild(collectValues);
    };
    collectValues(source);
    // A property read through a binding is trusted only when that binding is
    // only ever an object literal without spreads and never escapes: every
    // other reference is `binding.property`, so no alias, callee or computed
    // key can replace the property.
    const escaped = new Set<string>();
    for (const node of identifiers) {
        const parent = node.parent;
        const declaration =
            (ts.isVariableDeclaration(parent) && parent.name === node) ||
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node);
        const propertyReceiver =
            ts.isPropertyAccessExpression(parent) && parent.expression === node;
        if (!declaration && !propertyReceiver) escaped.add(identity(node));
    }
    const literalOnly = new Set(
        [...values]
            .filter(
                ([key, candidates]) =>
                    !key.includes(".") &&
                    !escaped.has(key) &&
                    candidates.every((candidate) => {
                        const literal = unwrap(candidate);
                        return (
                            ts.isObjectLiteralExpression(literal) &&
                            !literal.properties.some(ts.isSpreadAssignment)
                        );
                    }),
            )
            .map(([key]) => key),
    );
    // Greatest fixpoint: start from every key and drop each one that can hold
    // a non-derived value, so self-referencing growth (`dir = join(dir, x)`)
    // stays derived while any foreign value disqualifies the binding.
    const derivedVars = new Set(
        [...values.keys()].filter((key) => !key.includes(".")),
    );
    const derivedProps = new Set(
        [...values.keys()].filter(
            (key) =>
                key.includes(".") &&
                literalOnly.has(key.slice(0, key.indexOf("."))),
        ),
    );
    const derivationState: DerivationState = {
        identity,
        tmpdirBindings: new Set([...bindings.tmpdirLocals].map(identity)),
        osNamespaceBindings: new Set([...bindings.osNamespaces].map(identity)),
        vars: derivedVars,
        props: derivedProps,
    };
    for (let changed = true; changed; ) {
        changed = false;
        for (const derived of [derivedVars, derivedProps])
            for (const key of derived)
                if (
                    !(values.get(key) ?? []).every((value) =>
                        isDerivedFromTmpdir(value, bindings, derivationState),
                    )
                ) {
                    derived.delete(key);
                    changed = true;
                }
    }
    const findings: TempRootBypassFinding[] = [];
    const report = (node: ts.Node, rule: string, message: string) =>
        findings.push({
            path,
            line:
                source.getLineAndCharacterOfPosition(node.getStart(source))
                    .line + 1,
            rule,
            message,
        });
    const envAccessName = (node: ts.Node): string | undefined => {
        const envOf = (candidate: ts.Node): boolean => {
            const unwrapped = unwrap(candidate);
            return (
                ts.isPropertyAccessExpression(unwrapped) &&
                ts.isIdentifier(unwrapped.expression) &&
                unwrapped.expression.text === "process" &&
                unwrapped.name.text === "env"
            );
        };
        if (ts.isPropertyAccessExpression(node) && envOf(node.expression))
            return TEMP_ENV_NAMES.has(node.name.text)
                ? node.name.text
                : undefined;
        if (
            ts.isElementAccessExpression(node) &&
            envOf(node.expression) &&
            ts.isStringLiteral(node.argumentExpression) &&
            TEMP_ENV_NAMES.has(node.argumentExpression.text)
        )
            return node.argumentExpression.text;
        return undefined;
    };
    const visit = (node: ts.Node, parent: ts.Node | undefined) => {
        if (
            (ts.isStringLiteral(node) ||
                ts.isNoSubstitutionTemplateLiteral(node) ||
                ts.isTemplateHead(node)) &&
            isSystemTempPath(node.text)
        )
            report(
                node,
                "literal-temp-path",
                "Test code must create temporary files under tmpdir(), which the test run owns and removes; a literal system temp path bypasses the per-run root",
            );
        const folded = foldString(node, initializers);
        const maximalPlus =
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
            !(
                parent &&
                ts.isBinaryExpression(parent) &&
                parent.operatorToken.kind === ts.SyntaxKind.PlusToken
            );
        if (
            folded !== undefined &&
            isSystemTempPath(folded) &&
            (maximalPlus || ts.isTemplateExpression(node))
        )
            report(
                node,
                "constructed-temp-path",
                "Constructed system temp paths bypass the per-run root; build the path from tmpdir() instead",
            );
        if (
            ts.isCallExpression(node) &&
            isPathPropagatorCall(node, bindings) &&
            foldString(node.arguments[0] ?? node, initializers) === "/" &&
            node.arguments[1] !== undefined &&
            foldString(node.arguments[1], initializers) === "tmp"
        )
            report(
                node,
                "constructed-temp-path",
                'join("/", "tmp") constructs the system temp directory outside the per-run root; build the path from tmpdir() instead',
            );
        if (!ENV_EXEMPT_FILES.has(path)) {
            const envName = envAccessName(node);
            if (envName)
                report(
                    node,
                    "temp-env-access",
                    `Reading or assigning process.env.${envName} replaces tmpdir() with an uncontrolled location; src/__tests__/setup/test-temp-root.ts owns the temp environment`,
                );
        }
        if (ts.isCallExpression(node) && isMkdtempCall(node, bindings)) {
            const base = node.arguments[0];
            if (base && !isDerivedFromTmpdir(base, bindings, derivationState))
                report(
                    node,
                    "mkdtemp-base-not-tmpdir",
                    "mkdtemp base is not built from tmpdir() through bindings of this file; the created directory would escape the per-run root",
                );
        }
        node.forEachChild((child) => visit(child, node));
    };
    visit(source, undefined);
    return findings;
}

/**
 * Scan every test tree and test entry point for temp-root bypasses: literal
 * or constructed system temp paths, temp-environment access, and `mkdtemp`
 * calls whose base is not derived from `tmpdir()`. Derivation follows checker
 * symbols within one file: a binding counts only when every value it can hold
 * there comes from `tmpdir()`, and anything arriving from another module or a
 * parameter is rejected. Literal paths are recognized only when they fold to
 * a constant in the scanned file.
 */
export function checkTestTempRoots(
    root: string,
): readonly TempRootBypassFinding[] {
    const files = collectScannedFiles(root);
    const findings: TempRootBypassFinding[] = [];
    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: files });
        for (const file of files) {
            const project = snapshot.getDefaultProjectForFile(file);
            const source = project?.program.getSourceFile(file);
            if (!project || !source)
                throw new Error(
                    `Cannot parse ${relative(root, file)} for the temp-root check`,
                );
            findings.push(
                ...checkSourceFile(root, file, source, project.checker),
            );
        }
    } finally {
        api.close();
    }
    const manifestPath = join(root, "package.json");
    if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
            scripts?: Record<string, string>;
        };
        findings.push(...findPackageScriptBypasses(manifest.scripts ?? {}));
    }
    return findings;
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = checkTestTempRoots(process.cwd());
    for (const finding of findings)
        console.error(
            `${finding.path}:${finding.line} [${finding.rule}] ${finding.message}`,
        );
    if (findings.length) {
        console.error(
            `${findings.length} test temp-root bypass(es) found. Create temporary files only under tmpdir().`,
        );
        process.exitCode = 1;
    } else console.log("Test temp-root checks passed.");
}
