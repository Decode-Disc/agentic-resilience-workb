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
    /** Local names bound to `tmpdir` from the OS module. */
    tmpdirLocals: Set<string>;
    /** Local names bound to `mkdtemp`/`mkdtempSync` from the FS module. */
    mkdtempLocals: Set<string>;
    /** Local names bound to path propagators from the path module. */
    pathLocals: Set<string>;
    osNamespaces: Set<string>;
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
            if (kind === "os") bindings.osNamespaces.add(named.name.text);
            else bindings.importedElsewhere.add(named.name.text);
        } else if (named && ts.isNamedImports(named)) {
            for (const element of named.elements) {
                const imported = (element.propertyName ?? element.name).text;
                const local = element.name.text;
                if (kind === "os" && imported === "tmpdir")
                    bindings.tmpdirLocals.add(local);
                else if (kind === "fs" && MKDTEMP_NAMES.has(imported))
                    bindings.mkdtempLocals.add(local);
                else if (kind === "path" && PATH_PROPAGATORS.has(imported))
                    bindings.pathLocals.add(local);
                else bindings.importedElsewhere.add(local);
            }
        }
        if (clause.name && kind === "os")
            bindings.osNamespaces.add(clause.name.text);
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
                        bindings.tmpdirLocals.add(local);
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

function isTmpdirCall(node: ts.Node, bindings: ImportBindings): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee))
        return (
            bindings.tmpdirLocals.has(callee.text) ||
            (callee.text === "tmpdir" &&
                !bindings.importedElsewhere.has(callee.text))
        );
    if (ts.isPropertyAccessExpression(callee))
        return (
            callee.name.text === "tmpdir" &&
            ts.isIdentifier(unwrap(callee.expression)) &&
            bindings.osNamespaces.has(
                (unwrap(callee.expression) as ts.Identifier).text,
            )
        );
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

type DerivationState = {
    vars: ReadonlySet<string>;
    /** Property names assigned a derived value by some object literal in this file (e.g. a fixture's `root`). */
    props: ReadonlySet<string>;
};

/** True when the expression's value is built from `tmpdir()` within this file. */
function isDerivedFromTmpdir(
    node: ts.Node,
    bindings: ImportBindings,
    state: DerivationState,
): boolean {
    const { vars: derivedVars, props: derivedProps } = state;
    node = unwrap(node);
    if (ts.isAwaitExpression(node))
        return isDerivedFromTmpdir(node.expression, bindings, state);
    if (ts.isIdentifier(node)) return derivedVars.has(node.text);
    if (ts.isPropertyAccessExpression(node))
        return derivedProps.has(node.name.text);
    if (ts.isCallExpression(node)) {
        if (isTmpdirCall(node, bindings)) return true;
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
): TempRootBypassFinding[] {
    const path = relative(root, file).replaceAll("\\", "/");
    const bindings = importBindings(source);
    // Same-name declarations in different scopes are kept together: derivation
    // is flow-insensitive by name, so any derived initializer counts.
    const initializers = new Map<string, ts.Node[]>();
    const collectInitializers = (node: ts.Node) => {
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
    const objectProperties = new Map<string, ts.Node>();
    const collectProperties = (node: ts.Node) => {
        if (ts.isObjectLiteralExpression(node))
            for (const property of node.properties) {
                if (ts.isPropertyAssignment(property))
                    objectProperties.set(
                        property.name.getText(source).replaceAll(/["']/g, ""),
                        property.initializer,
                    );
                else if (
                    ts.isShorthandPropertyAssignment(property) &&
                    ts.isIdentifier(property.name)
                )
                    objectProperties.set(property.name.text, property.name);
            }
        node.forEachChild(collectProperties);
    };
    collectProperties(source);
    const derivedVars = new Set<string>();
    const derivedProps = new Set<string>();
    const derivationState: DerivationState = {
        vars: derivedVars,
        props: derivedProps,
    };
    for (let changed = true; changed; ) {
        changed = false;
        for (const [name, candidates] of initializers) {
            if (
                !derivedVars.has(name) &&
                candidates.some((initializer) =>
                    isDerivedFromTmpdir(initializer, bindings, derivationState),
                )
            ) {
                derivedVars.add(name);
                changed = true;
            }
        }
        for (const [name, initializer] of objectProperties) {
            if (
                !derivedProps.has(name) &&
                isDerivedFromTmpdir(initializer, bindings, derivationState)
            ) {
                derivedProps.add(name);
                changed = true;
            }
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
                    "mkdtemp base is not built from tmpdir() (or a variable assigned from it in this file); the created directory would escape the per-run root",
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
 * calls whose base is not derived from `tmpdir()`. The check reasons about
 * call arguments through the TypeScript AST; it cannot follow values that
 * arrive from other modules or from runtime computation (see AGENTS.md).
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
            if (!source)
                throw new Error(
                    `Cannot parse ${relative(root, file)} for the temp-root check`,
                );
            findings.push(...checkSourceFile(root, file, source));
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
