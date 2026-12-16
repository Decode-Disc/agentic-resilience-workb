import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

export type ModelContractFinding = {
    file: string;
    line: number;
    rule: string;
    message: string;
};

/** Canonical operation names live in this leaf module; read through the AST so the registry stays the single source of truth. */
export const OPERATION_NAMES_FILE = "convex/execution/operationNames.ts";

/** TS files whose strings can reach the model and therefore must reference operations through canonical constants. */
export const MODEL_VISIBLE_FILES = [
    "convex/execution/agentDefinition.ts",
    "convex/execution/context.ts",
    "convex/execution/commonOperations.ts",
    "convex/execution/commonRefusals.ts",
    "convex/execution/agentSkills.ts",
    "convex/execution/invocationResponseAdoption.ts",
    "convex/integrations/modelInput.ts",
    "convex/integrations/piInvocation.ts",
    "convex/domain/workbenchAgent.ts",
    "convex/domain/workbenchAgentOperations.ts",
    "convex/domain/workbenchRefusals.ts",
    "convex/domain/savedMaterialAgentOperations.ts",
    "convex/domain/savedMaterialOperationResults.ts",
    "convex/domain/savedMaterialInspection.ts",
    "convex/domain/documentaryRefusals.ts",
    "convex/domain/sourcesAgent.ts",
    "convex/domain/sourcesRefusals.ts",
    "convex/domain/sources.ts",
    "convex/domain/validationRefusals.ts",
    "convex/domain/conversationValidationOperations.ts",
    "convex/domain/executionValidationOperations.ts",
    "convex/domain/framingProvenance.ts",
    "convex/domain/framingChronology.ts",
    "convex/execution/agentCatalog.ts",
    "convex/domain/conversationValidation.ts",
    "convex/domain/executionValidationAgent.ts",
    "convex/domain/workbenchContext.ts",
] as const;

/** Files allowed to spell refusal codes: the catalog owner and non-OperationOutcome envelopes. */
export const REFUSAL_CODE_EXCLUDED_FILES = new Set([
    "convex/execution/refusalCatalog.ts",
    "convex/adminOperations.ts",
    "convex/execution/operationContracts.ts",
    "convex/integrations/piStorage.ts",
    // Tier 1 hot-path bundle ceiling: constructs code-only outcomes without
    // importing commonRefusals's diagnostic text table.
    "convex/execution/piControl.ts",
]);

function* tsSources(directory: string): Generator<string> {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === "_generated") continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) yield* tsSources(path);
        else if (entry.name.endsWith(".ts")) yield path;
    }
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function unwrap(node: ts.Node): ts.Node {
    return ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
        ? unwrap(node.expression)
        : node;
}

type LiteralTextNode =
    | ts.StringLiteral
    | ts.NoSubstitutionTemplateLiteral
    | ts.TemplateHead
    | ts.TemplateMiddle
    | ts.TemplateTail;

function isLiteralTextNode(node: ts.Node): node is LiteralTextNode {
    return (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
    );
}

function literalText(node: ts.Node): string | undefined {
    const unwrapped = unwrap(node);
    return ts.isStringLiteral(unwrapped) ||
        ts.isNoSubstitutionTemplateLiteral(unwrapped)
        ? unwrapped.text
        : undefined;
}

/** Last segment of a callee chain (`buildOperationRefusal`, `v.literal`, `catalog.refused`), undefined for computed callees. */
function calleeName(expression: ts.Node): string | undefined {
    const node = unwrap(expression);
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    return undefined;
}

function propertyKey(node: ts.Node): string | undefined {
    if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return node.text;
    return undefined;
}

/**
 * Canonical registered operation names from `operationNames.ts`: values of the
 * string constants listed in `OPERATION_NAME_VALUES`, resolved through the AST.
 */
export function operationNamesFromSource(
    source: ts.SourceFile,
): readonly string[] {
    const constants = new Map<string, string>();
    let listed: readonly ts.Node[] | undefined;
    for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
                continue;
            const initializer = unwrap(declaration.initializer);
            if (ts.isStringLiteral(initializer))
                constants.set(declaration.name.text, initializer.text);
            else if (
                declaration.name.text === "OPERATION_NAME_VALUES" &&
                ts.isArrayLiteralExpression(initializer)
            )
                listed = initializer.elements;
        }
    }
    const names: string[] = [];
    for (const element of listed ?? []) {
        const node = unwrap(element);
        const name = ts.isStringLiteral(node)
            ? node.text
            : ts.isIdentifier(node)
              ? constants.get(node.text)
              : undefined;
        if (name && !names.includes(name)) names.push(name);
    }
    if (names.length) return names;
    return [...new Set(constants.values())];
}

function collectLiteralSubtree(node: ts.Node, excluded: Set<ts.Node>): void {
    if (isLiteralTextNode(node)) excluded.add(node);
    node.forEachChild((child) => collectLiteralSubtree(child, excluded));
}

function collectLiteralOperand(node: ts.Node, excluded: Set<ts.Node>): void {
    const operand = unwrap(node);
    if (isLiteralTextNode(operand) || ts.isTemplateExpression(operand))
        collectLiteralSubtree(operand, excluded);
}

/** Literal nodes that are definitions, type-level values, module specifiers, property names, or discriminant comparisons. */
function excludedLiterals(source: ts.SourceFile): Set<ts.Node> {
    const excluded = new Set<ts.Node>();
    const visit = (node: ts.Node) => {
        if (
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier
        )
            excluded.add(node.moduleSpecifier);
        if (ts.isCallExpression(node)) {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const [specifier] = node.arguments;
                if (specifier) collectLiteralSubtree(specifier, excluded);
            } else if (calleeName(node.expression) === "defineOperation") {
                const [name] = node.arguments;
                if (name) collectLiteralSubtree(name, excluded);
            } else {
                const expr = unwrap(node.expression);
                if (
                    ts.isPropertyAccessExpression(expr) &&
                    expr.name.text === "literal" &&
                    ts.isIdentifier(expr.expression) &&
                    ["v", "z"].includes(expr.expression.text)
                ) {
                    for (const argument of node.arguments)
                        collectLiteralSubtree(argument, excluded);
                }
            }
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind ===
                ts.SyntaxKind.EqualsEqualsEqualsToken ||
                node.operatorToken.kind ===
                    ts.SyntaxKind.ExclamationEqualsEqualsToken)
        ) {
            collectLiteralOperand(node.left, excluded);
            collectLiteralOperand(node.right, excluded);
        }
        if (ts.isCaseClause(node))
            collectLiteralOperand(node.expression, excluded);
        if (
            ts.isPropertyAssignment(node) ||
            ts.isPropertyDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node) ||
            ts.isEnumMember(node) ||
            ts.isBindingElement(node)
        ) {
            if (node.name && isLiteralTextNode(node.name))
                excluded.add(node.name);
            if (
                "propertyName" in node &&
                node.propertyName &&
                isLiteralTextNode(node.propertyName)
            )
                excluded.add(node.propertyName);
        }
        if (ts.isComputedPropertyName(node))
            collectLiteralSubtree(node.expression, excluded);
        node.forEachChild(visit);
    };
    visit(source);
    return excluded;
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rule 1: no hand-written operation names in model-visible strings. Snake_case
 * registry names match as whole words; `read` matches only the explicit
 * tool-reference forms `` `read` `` and `read tool`, never English prose.
 */
export function checkOperationNamesInSource(
    source: ts.SourceFile,
    file: string,
    operationNames: readonly string[],
): ModelContractFinding[] {
    const findings: ModelContractFinding[] = [];
    const excluded = excludedLiterals(source);
    const patterns = operationNames
        .filter((name) => name !== "read")
        .map((name) => ({
            name,
            pattern: new RegExp(`\\b${escapeRegExp(name)}\\b`),
        }));
    const readPatterns = [/`read`/, /\bread tool\b/];
    const visit = (node: ts.Node) => {
        if (ts.isTypeNode(node)) return;
        if (isLiteralTextNode(node) && !excluded.has(node)) {
            for (const { name, pattern } of patterns)
                if (pattern.test(node.text))
                    findings.push({
                        file,
                        line: lineOf(source, node),
                        rule: "hand-written-operation-name",
                        message: `Hand-written operation name "${name}" in model-visible text; interpolate the canonical constant from convex/execution/operationNames.ts`,
                    });
            if (
                operationNames.includes("read") &&
                readPatterns.some((pattern) => pattern.test(node.text))
            )
                findings.push({
                    file,
                    line: lineOf(source, node),
                    rule: "hand-written-operation-name",
                    message:
                        'Hand-written skill-read tool reference ("read"); interpolate SKILL_READ from convex/execution/operationNames.ts',
                });
        }
        node.forEachChild(visit);
    };
    visit(source);
    return findings;
}

/**
 * Rule 2: no hardcoded `code: "..."` at OperationOutcome refusal sites outside
 * the catalog owner and non-OperationOutcome envelopes.
 */
export function checkRefusalCodesInSource(
    source: ts.SourceFile,
    file: string,
): ModelContractFinding[] {
    const findings: ModelContractFinding[] = [];
    const visit = (node: ts.Node, parent?: ts.Node) => {
        if (ts.isTypeNode(node)) return;
        if (ts.isObjectLiteralExpression(node)) {
            const inCompletionEnvelope =
                parent !== undefined &&
                ts.isCallExpression(parent) &&
                calleeName(parent.expression) ===
                    "renderCompletionToolOutcome" &&
                parent.arguments.includes(node);
            if (!inCompletionEnvelope) {
                let kind: string | undefined;
                let codeNode: ts.Node | undefined;
                let code: string | undefined;
                for (const property of node.properties) {
                    if (!ts.isPropertyAssignment(property)) continue;
                    const key = propertyKey(property.name);
                    if (key === "kind")
                        kind = literalText(property.initializer);
                    if (key === "code") {
                        codeNode = property;
                        code = literalText(property.initializer);
                    }
                }
                if (
                    code !== undefined &&
                    codeNode &&
                    (kind === "refused" || kind === "unavailable")
                )
                    findings.push({
                        file,
                        line: lineOf(source, codeNode),
                        rule: "hardcoded-refusal-code",
                        message: `Hardcoded OperationOutcome refusal code "${code}"; construct the outcome through the owning typed refusal catalog`,
                    });
            }
        }
        if (
            ts.isCallExpression(node) &&
            calleeName(node.expression) === "buildOperationRefusal"
        ) {
            const codeArg = node.arguments[1];
            const code = codeArg ? literalText(codeArg) : undefined;
            if (code !== undefined && codeArg)
                findings.push({
                    file,
                    line: lineOf(source, codeArg),
                    rule: "hardcoded-refusal-code",
                    message: `Hardcoded buildOperationRefusal code "${code}"; pass a catalogued code from the owning typed refusal catalog`,
                });
        }
        node.forEachChild((child) => visit(child, node));
    };
    visit(source);
    return findings;
}

/** Run both rules over the repository rooted at `root`. */
export function checkModelContracts(
    root: string,
): readonly ModelContractFinding[] {
    const modelVisible = MODEL_VISIBLE_FILES.filter((file) =>
        existsSync(join(root, file)),
    );
    const refusalScan = [...tsSources(resolve(root, "convex"))]
        .map((path) => relative(root, path).replaceAll("\\", "/"))
        .filter(
            (file) =>
                !REFUSAL_CODE_EXCLUDED_FILES.has(file) &&
                !file.startsWith("convex/_generated/"),
        );
    const files = [
        ...new Set([
            ...modelVisible.map((file) => join(root, file)),
            join(root, OPERATION_NAMES_FILE),
            ...refusalScan.map((file) => join(root, file)),
        ]),
    ];
    const findings: ModelContractFinding[] = [];
    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: files });
        const sources = new Map<string, ts.SourceFile>();
        for (const path of files) {
            const project = snapshot.getDefaultProjectForFile(path);
            const source = project?.program.getSourceFile(path);
            if (!source) throw new Error(`Cannot parse ${path}`);
            sources.set(relative(root, path).replaceAll("\\", "/"), source);
        }
        const operationNamesSource = sources.get(OPERATION_NAMES_FILE);
        if (!operationNamesSource)
            throw new Error(
                `Cannot resolve operation names from ${OPERATION_NAMES_FILE}`,
            );
        const operationNames = operationNamesFromSource(operationNamesSource);
        for (const file of modelVisible) {
            const source = sources.get(file);
            if (source)
                findings.push(
                    ...checkOperationNamesInSource(
                        source,
                        file,
                        operationNames,
                    ),
                );
        }
        for (const file of refusalScan) {
            const source = sources.get(file);
            if (source)
                findings.push(...checkRefusalCodesInSource(source, file));
        }
    } finally {
        api.close();
    }
    return findings.sort(
        (a, b) =>
            a.file.localeCompare(b.file) ||
            a.line - b.line ||
            a.rule.localeCompare(b.rule) ||
            a.message.localeCompare(b.message),
    );
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const findings = checkModelContracts(process.cwd());
    for (const finding of findings)
        console.error(
            `${finding.file}:${finding.line} [${finding.rule}] ${finding.message}`,
        );
    if (findings.length) process.exitCode = 1;
    else console.log("Model contract checks passed.");
}
