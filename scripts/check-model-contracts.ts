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
    "convex/domain/qualificationOverlap.ts",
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

/** Files allowed to construct raw `new ConvexError(...)` (canonical error owners and non-agent UI/campaign envelopes). */
export const RAW_CONVEX_ERROR_ALLOWED_FILES = new Set([
    "convex/execution/errors.ts",
    "convex/domain/sourcePreparationAuthority.ts",
    "convex/qualificationCampaigns.ts",
    "convex/qualificationAccess.ts",
    "convex/sources.ts",
    "convex/sourceActions.ts",
    "convex/sourceIntake.ts",
    "convex/researchLaunch.ts",
    "convex/providerCalls.ts",
    "convex/exaDiscoveryActions.ts",
]);

const TYPED_ERROR_CONSTRUCTORS: ReadonlyMap<string, number> = new Map([
    ["executionError", 0],
    ["operationPinRefusalError", 0],
    ["sourcePreparationError", 0],
    ["buildOperationRefusal", 1],
]);

const PERSISTED_ERROR_CONSTRUCTORS = new Set([
    "persistedExecutionError",
    "persistedSourcePreparationError",
]);

function importAliasMap(source: ts.SourceFile): Map<string, string> {
    const aliases = new Map<string, string>();
    for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement)) continue;
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        for (const element of bindings.elements) {
            if (element.isTypeOnly) continue;
            if (element.propertyName)
                aliases.set(element.name.text, element.propertyName.text);
        }
    }
    return aliases;
}

function isConstAssertion(type: ts.TypeNode): boolean {
    return (
        ts.isTypeReferenceNode(type) &&
        ts.isIdentifier(type.typeName) &&
        type.typeName.text === "const"
    );
}

/**
 * Minimal checker surface for symbol-identity resolution: the batch overload
 * of `Project.checker.getSymbolAtLocation`, as used by
 * `scripts/check-execution-boundaries.ts`.
 */
export interface SymbolIdentityChecker {
    getSymbolAtLocation(
        nodes: readonly ts.Node[],
    ): readonly ({ readonly id: number } | undefined)[];
}

type CastLocalResolution = (node: ts.Identifier) => string | undefined;

function isScopeNode(node: ts.Node): boolean {
    return (
        ts.isSourceFile(node) ||
        ts.isBlock(node) ||
        ts.isCaseBlock(node) ||
        ts.isModuleBlock(node) ||
        ts.isCatchClause(node) ||
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
    );
}

type LocalDeclarations = {
    scopes: Map<ts.Node, Map<string, string | undefined>>;
    castDeclarations: { nameNode: ts.Identifier; cast: string }[];
};

/**
 * Lexical declarations grouped by scope node. A name maps to its unchecked
 * cast text, or to `undefined` for a clean binding (which shadows any
 * cast-bound binding of the same name in an outer scope).
 */
function collectLocalDeclarations(source: ts.SourceFile): LocalDeclarations {
    const scopes = new Map<ts.Node, Map<string, string | undefined>>();
    const castDeclarations: LocalDeclarations["castDeclarations"] = [];
    const visit = (node: ts.Node, stack: Map<string, string | undefined>[]) => {
        const pushed = isScopeNode(node);
        if (pushed) {
            const scope = new Map<string, string | undefined>();
            scopes.set(node, scope);
            stack.push(scope);
        }
        const current = stack[stack.length - 1];
        if (current) {
            if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
                const cast = node.initializer
                    ? uncheckedCastText(node.initializer)
                    : undefined;
                current.set(node.name.text, cast);
                if (cast) castDeclarations.push({ nameNode: node.name, cast });
            } else if (
                ts.isParameterDeclaration(node) &&
                ts.isIdentifier(node.name)
            ) {
                if (!current.has(node.name.text))
                    current.set(node.name.text, undefined);
            }
        }
        node.forEachChild((child) => visit(child, stack));
        if (pushed) stack.pop();
    };
    visit(source, []);
    return { scopes, castDeclarations };
}

function lexicalCastResolution(
    stack: readonly Map<string, string | undefined>[],
): CastLocalResolution {
    return (node) => {
        for (let index = stack.length - 1; index >= 0; index--) {
            const scope = stack[index];
            if (scope?.has(node.text)) return scope.get(node.text);
        }
        return undefined;
    };
}

function symbolCastResolution(
    source: ts.SourceFile,
    castDeclarations: LocalDeclarations["castDeclarations"],
    checker: SymbolIdentityChecker,
): CastLocalResolution {
    const identifiers: ts.Identifier[] = [];
    const collect = (node: ts.Node) => {
        if (ts.isIdentifier(node)) identifiers.push(node);
        node.forEachChild(collect);
    };
    collect(source);
    const symbols = checker.getSymbolAtLocation(identifiers);
    const symbolIdByNode = new Map<ts.Identifier, number>();
    identifiers.forEach((node, index) => {
        const id = symbols[index]?.id;
        if (id !== undefined) symbolIdByNode.set(node, id);
    });
    const castBySymbol = new Map<number, string>();
    for (const declaration of castDeclarations) {
        const id = symbolIdByNode.get(declaration.nameNode);
        if (id !== undefined) castBySymbol.set(id, declaration.cast);
    }
    return (node) => {
        const id = symbolIdByNode.get(node);
        return id !== undefined ? castBySymbol.get(id) : undefined;
    };
}

function uncheckedCastText(
    node: ts.Node,
    resolveCastLocal?: CastLocalResolution,
): string | undefined {
    let found: string | undefined;
    const scan = (current: ts.Node) => {
        if (found) return;
        if (ts.isTypeNode(current)) return;
        if (
            ts.isAssertionExpression(current) &&
            !isConstAssertion(current.type)
        ) {
            found = current.type.getText();
            return;
        }
        if (ts.isAssertionExpression(current)) {
            scan(current.expression);
            return;
        }
        // Only the branches produce the code value; the condition does not.
        if (ts.isConditionalExpression(current)) {
            scan(current.whenTrue);
            scan(current.whenFalse);
            return;
        }
        // Property names are not value references to a same-named local.
        if (ts.isPropertyAccessExpression(current)) {
            scan(current.expression);
            return;
        }
        if (ts.isPropertyAssignment(current)) {
            scan(current.initializer);
            return;
        }
        if (ts.isComputedPropertyName(current)) return;
        if (ts.isShorthandPropertyAssignment(current)) {
            scan(current.name);
            if (current.objectAssignmentInitializer)
                scan(current.objectAssignmentInitializer);
            return;
        }
        if (
            ts.isVariableDeclaration(current) ||
            ts.isParameterDeclaration(current) ||
            ts.isBindingElement(current)
        ) {
            if (current.initializer) scan(current.initializer);
            return;
        }
        if (ts.isIdentifier(current)) {
            if (resolveCastLocal) found = resolveCastLocal(current);
            return;
        }
        current.forEachChild(scan);
    };
    scan(node);
    return found;
}

function hasLiteralOrTemplateCode(node: ts.Node): string | undefined {
    const current = unwrap(node);
    if (
        ts.isStringLiteral(current) ||
        ts.isNoSubstitutionTemplateLiteral(current)
    )
        return current.text;
    if (ts.isTemplateExpression(current)) return current.getText();
    if (
        ts.isBinaryExpression(current) &&
        (current.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
            current.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    )
        return (
            hasLiteralOrTemplateCode(current.left) ??
            hasLiteralOrTemplateCode(current.right)
        );
    if (ts.isConditionalExpression(current))
        return (
            hasLiteralOrTemplateCode(current.whenTrue) ??
            hasLiteralOrTemplateCode(current.whenFalse)
        );
    return undefined;
}

/**
 * Rule 3: disallow unchecked type-assertion casts on error code arguments
 * (including aliased imports, angle-bracket casts, and cast-bound locals),
 * literal/template codes passed to persisted-error helpers, and raw
 * `new ConvexError(...)` outside explicit owner modules.
 */
export function checkErrorConstructorsInSource(
    source: ts.SourceFile,
    file: string,
    checker?: SymbolIdentityChecker,
): ModelContractFinding[] {
    const findings: ModelContractFinding[] = [];
    const allowRawConvexError = RAW_CONVEX_ERROR_ALLOWED_FILES.has(file);
    const aliases = importAliasMap(source);
    const localDeclarations = collectLocalDeclarations(source);
    const symbolResolution = checker
        ? symbolCastResolution(
              source,
              localDeclarations.castDeclarations,
              checker,
          )
        : undefined;
    const canonicalCallee = (expression: ts.Node) => {
        const raw = calleeName(expression);
        return raw ? (aliases.get(raw) ?? raw) : undefined;
    };
    const visit = (node: ts.Node, stack: Map<string, string | undefined>[]) => {
        if (ts.isTypeNode(node)) return;
        const resolveCastLocal: CastLocalResolution =
            symbolResolution ?? lexicalCastResolution(stack);
        if (ts.isCallExpression(node)) {
            const name = canonicalCallee(node.expression);
            if (name) {
                const codeArgIndex = TYPED_ERROR_CONSTRUCTORS.get(name);
                if (codeArgIndex !== undefined) {
                    const codeArg = node.arguments[codeArgIndex];
                    const cast = codeArg
                        ? uncheckedCastText(codeArg, resolveCastLocal)
                        : undefined;
                    if (cast && codeArg)
                        findings.push({
                            file,
                            line: lineOf(source, codeArg),
                            rule: "unchecked-error-code-cast",
                            message: `Unchecked cast "as ${cast}" in ${name}(); narrow the code at its producer or use persistedExecutionError for serialized records`,
                        });
                }
                if (PERSISTED_ERROR_CONSTRUCTORS.has(name)) {
                    const codeArg = node.arguments[0];
                    const literal = codeArg
                        ? hasLiteralOrTemplateCode(codeArg)
                        : undefined;
                    if (literal !== undefined && codeArg)
                        findings.push({
                            file,
                            line: lineOf(source, codeArg),
                            rule: "persisted-error-literal-code",
                            message: `Literal/template code "${literal}" passed to ${name}(); use executionError or sourcePreparationError for authored codes`,
                        });
                    const fallbackArg = node.arguments[1];
                    const fallbackCast = fallbackArg
                        ? uncheckedCastText(fallbackArg, resolveCastLocal)
                        : undefined;
                    if (fallbackCast && fallbackArg)
                        findings.push({
                            file,
                            line: lineOf(source, fallbackArg),
                            rule: "unchecked-error-code-cast",
                            message: `Unchecked cast "as ${fallbackCast}" in ${name}() fallback; supply a typed ExecutionErrorCode literal`,
                        });
                }
            }
        }
        if (
            !allowRawConvexError &&
            ts.isNewExpression(node) &&
            canonicalCallee(node.expression) === "ConvexError"
        ) {
            findings.push({
                file,
                line: lineOf(source, node),
                rule: "raw-convex-error-code",
                message:
                    "Raw new ConvexError(...) outside canonical error owners; use executionError or sourcePreparationError",
            });
        }
        const pushed = isScopeNode(node);
        if (pushed)
            stack.push(
                localDeclarations.scopes.get(node) ??
                    new Map<string, string | undefined>(),
            );
        node.forEachChild((child) => visit(child, stack));
        if (pushed) stack.pop();
    };
    visit(source, []);
    return findings;
}

/** File that unions every refusal catalog code into `CatalogRefusalCode`. */
export const REFUSAL_CODES_FILE = "convex/execution/refusalCodes.ts";

/** File defining `defineRefusalCatalog` itself; excluded from completeness. */
export const REFUSAL_CATALOG_FILE = "convex/execution/refusalCatalog.ts";

function definesRefusalCatalog(source: ts.SourceFile): boolean {
    const localNames = new Set<string>(["defineRefusalCatalog"]);
    for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement)) continue;
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        for (const element of bindings.elements) {
            const original = element.propertyName?.text ?? element.name.text;
            if (original === "defineRefusalCatalog")
                localNames.add(element.name.text);
        }
    }
    let found = false;
    const visit = (node: ts.Node) => {
        if (found) return;
        if (
            ts.isCallExpression(node) &&
            localNames.has(calleeName(node.expression) ?? "")
        ) {
            found = true;
            return;
        }
        node.forEachChild(visit);
    };
    visit(source);
    return found;
}

function joinPosix(directory: string, specifier: string): string {
    const parts: string[] = [];
    for (const part of `${directory}/${specifier}`.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") parts.pop();
        else parts.push(part);
    }
    return parts.join("/");
}

function importedModuleFiles(source: ts.SourceFile, file: string): Set<string> {
    const imported = new Set<string>();
    const directory = file.includes("/")
        ? file.slice(0, file.lastIndexOf("/"))
        : ".";
    for (const statement of source.statements) {
        if (
            !ts.isImportDeclaration(statement) &&
            !ts.isExportDeclaration(statement)
        )
            continue;
        const specifierNode = statement.moduleSpecifier;
        if (!specifierNode || !ts.isStringLiteral(specifierNode)) continue;
        const specifier = specifierNode.text;
        let resolved: string | undefined;
        if (specifier.startsWith("@convex/"))
            resolved = `convex/${specifier.slice("@convex/".length)}`;
        else if (specifier.startsWith("."))
            resolved = joinPosix(directory, specifier);
        if (!resolved) continue;
        if (!resolved.endsWith(".ts")) resolved += ".ts";
        imported.add(resolved);
    }
    return imported;
}

/**
 * Every file under `convex/` that calls `defineRefusalCatalog(...)` must be
 * imported by `convex/execution/refusalCodes.ts`, otherwise its codes never
 * join `CatalogRefusalCode`.
 */
export function checkRefusalCatalogCompleteness(
    sources: ReadonlyMap<string, ts.SourceFile>,
): ModelContractFinding[] {
    const codesSource = sources.get(REFUSAL_CODES_FILE);
    const imported = codesSource
        ? importedModuleFiles(codesSource, REFUSAL_CODES_FILE)
        : new Set<string>();
    const findings: ModelContractFinding[] = [];
    for (const [file, source] of sources) {
        if (file === REFUSAL_CATALOG_FILE) continue;
        if (!definesRefusalCatalog(source)) continue;
        if (imported.has(file)) continue;
        findings.push({
            file: REFUSAL_CODES_FILE,
            line: 1,
            rule: "missing-refusal-catalog-import",
            message: `Refusal catalog ${file} calls defineRefusalCatalog(...) but is not imported by ${REFUSAL_CODES_FILE}; import it there so its codes join CatalogRefusalCode`,
        });
    }
    return findings.sort((a, b) => a.message.localeCompare(b.message));
}

/** The single owner that states structured response contracts to the model. */
const RESPONSE_CONTRACT_FILE = "convex/integrations/responseContract.ts";
const STRUCTURED_OUTPUT_ENTRY_POINTS = new Set([
    "Output",
    "generateObject",
    "streamObject",
]);
/** Evaluation records and run outputs are frozen evidence, not maintained call sites. */
const STRUCTURED_OUTPUT_SKIPPED_DIRECTORIES = [
    "scripts/evaluations/archives/",
    "scripts/evaluations/source-selection/runs/",
];

/**
 * A structured-output call constrains the reply through `response_format`, which many providers never show the model.
 * A file that imports an AI SDK structured-output entry point must therefore import the shared response-contract
 * middleware, which states the schema in the prompt. Dynamic imports of `ai` are not inspected.
 */
export function checkStructuredOutputContractInSource(
    source: ts.SourceFile,
    file: string,
): ModelContractFinding[] {
    if (file === RESPONSE_CONTRACT_FILE) return [];
    const uses: Array<{ node: ts.Node; name: string }> = [];
    for (const statement of source.statements) {
        if (
            !ts.isImportDeclaration(statement) ||
            !ts.isStringLiteral(statement.moduleSpecifier) ||
            statement.moduleSpecifier.text !== "ai"
        )
            continue;
        const clause = statement.importClause;
        if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword)
            continue;
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings))
            uses.push({ node: statement, name: `* as ${bindings.name.text}` });
        else if (bindings && ts.isNamedImports(bindings))
            for (const element of bindings.elements) {
                const imported = (element.propertyName ?? element.name).text;
                if (
                    !element.isTypeOnly &&
                    STRUCTURED_OUTPUT_ENTRY_POINTS.has(imported)
                )
                    uses.push({ node: element, name: imported });
            }
    }
    if (
        !uses.length ||
        importedModuleFiles(source, file).has(RESPONSE_CONTRACT_FILE)
    )
        return [];
    return uses.map(({ node, name }) => ({
        file,
        line: lineOf(source, node),
        rule: "structured-output-without-response-contract",
        message: `${name} from "ai" must be paired with responseContractMiddleware from ${RESPONSE_CONTRACT_FILE}, so the model sees the response schema that response_format only enforces`,
    }));
}

/** Run all model-contract rules over the repository rooted at `root`. */
export function checkModelContracts(
    root: string,
): readonly ModelContractFinding[] {
    const modelVisible = MODEL_VISIBLE_FILES.filter((file) =>
        existsSync(join(root, file)),
    );
    const allConvex = [...tsSources(resolve(root, "convex"))]
        .map((path) => relative(root, path).replaceAll("\\", "/"))
        .filter((file) => !file.startsWith("convex/_generated/"));
    const structuredOutputScan = [
        ...allConvex,
        ...[...tsSources(resolve(root, "scripts"))]
            .map((path) => relative(root, path).replaceAll("\\", "/"))
            .filter(
                (file) =>
                    !STRUCTURED_OUTPUT_SKIPPED_DIRECTORIES.some((directory) =>
                        file.startsWith(directory),
                    ),
            ),
    ];
    const refusalScan = allConvex.filter(
        (file) => !REFUSAL_CODE_EXCLUDED_FILES.has(file),
    );
    const files = [
        ...new Set([
            ...modelVisible.map((file) => join(root, file)),
            join(root, OPERATION_NAMES_FILE),
            ...structuredOutputScan.map((file) => join(root, file)),
        ]),
    ];
    const findings: ModelContractFinding[] = [];
    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: files });
        const sources = new Map<string, ts.SourceFile>();
        const checkers = new Map<string, SymbolIdentityChecker>();
        for (const path of files) {
            const project = snapshot.getDefaultProjectForFile(path);
            const source = project?.program.getSourceFile(path);
            if (!source) throw new Error(`Cannot parse ${path}`);
            const file = relative(root, path).replaceAll("\\", "/");
            sources.set(file, source);
            if (project) checkers.set(file, project.checker);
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
        findings.push(...checkRefusalCatalogCompleteness(sources));
        for (const file of structuredOutputScan) {
            const source = sources.get(file);
            if (source)
                findings.push(
                    ...checkStructuredOutputContractInSource(source, file),
                );
        }
        for (const file of allConvex) {
            const source = sources.get(file);
            if (source)
                findings.push(
                    ...checkErrorConstructorsInSource(
                        source,
                        file,
                        checkers.get(file),
                    ),
                );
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
