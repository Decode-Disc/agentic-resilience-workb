import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript/unstable/ast";
import { API } from "typescript/unstable/sync";

const AUTHORITY_FILE = "convex/execution/agentAuthorityCatalog.ts";
const CATALOG_FILE = "convex/execution/agentCatalog.ts";
const SKILL_PACKAGES_FILE = "convex/integrations/agentSkillPackages.json";
const PI_PROFILES_FILE = "convex/integrations/piInputProfiles.json";
const PI_CATALOG_FILE = "convex/integrations/piInputProfileCatalog.json";
const DEFINITION_FILES = [
    "convex/execution/agentSkillContracts.ts",
    "convex/domain/workbenchAgent.ts",
    "convex/domain/sourcesAgent.ts",
    "convex/domain/savedMaterialInspection.ts",
    "convex/domain/conversationValidation.ts",
    "convex/domain/executionValidationAgent.ts",
];
const EXPECTED_DEFINITION_COUNT = 5;

type Finding = { file: string; message: string };
type Report = (file: string, message: string) => void;

function unwrap(node: ts.Node): ts.Node {
    return ts.isAsExpression(node) ||
        ts.isParenthesizedExpression(node) ||
        ts.isNonNullExpression(node) ||
        ts.isSatisfiesExpression(node)
        ? unwrap(node.expression)
        : node;
}

function propertyName(
    property: ts.ObjectLiteralElementLike,
): string | undefined {
    if (ts.isSpreadAssignment(property)) return undefined;
    const name = property.name;
    if (!name) return undefined;
    if (
        ts.isIdentifier(name) ||
        ts.isStringLiteral(name) ||
        ts.isNumericLiteral(name)
    )
        return name.text;
    if (ts.isComputedPropertyName(name)) {
        const expression = unwrap(name.expression);
        if (ts.isIdentifier(expression) || ts.isStringLiteral(expression))
            return expression.text;
    }
    return undefined;
}

function variableDeclaration(
    source: ts.SourceFile,
    name: string,
): ts.VariableDeclaration | undefined {
    for (const statement of source.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations)
            if (
                ts.isIdentifier(declaration.name) &&
                declaration.name.text === name
            )
                return declaration;
    }
}

function functionDeclaration(
    source: ts.SourceFile,
    name: string,
): ts.FunctionDeclaration | undefined {
    for (const statement of source.statements)
        if (
            ts.isFunctionDeclaration(statement) &&
            statement.name?.text === name
        )
            return statement;
}

function objectLiteral(
    initializer: ts.Expression | undefined,
): ts.ObjectLiteralExpression | undefined {
    if (!initializer) return undefined;
    const value = unwrap(initializer);
    return ts.isObjectLiteralExpression(value) ? value : undefined;
}

function returnedExpression(
    declaration: ts.FunctionDeclaration | undefined,
): ts.Expression | undefined {
    if (!declaration?.body) return undefined;
    for (const statement of declaration.body.statements)
        if (ts.isReturnStatement(statement) && statement.expression)
            return statement.expression;
}

function objectProperties(object: ts.ObjectLiteralExpression) {
    return object.properties.filter(ts.isPropertyAssignment);
}

function collectPackageIds(source: ts.SourceFile): Set<string> {
    const ids = new Set<string>();
    const visit = (node: ts.Node) => {
        if (
            ts.isPropertyAssignment(node) &&
            propertyName(node) === "packageId" &&
            ts.isStringLiteral(node.initializer)
        )
            ids.add(node.initializer.text);
        node.forEachChild(visit);
    };
    visit(source);
    return ids;
}

function checkVersions(report: Report, authoritySource: ts.SourceFile) {
    const currentVersions = objectLiteral(
        variableDeclaration(authoritySource, "currentVersions")?.initializer,
    );
    if (!currentVersions) {
        report(
            AUTHORITY_FILE,
            "currentVersions is not an object literal; the active version registry is unreadable",
        );
        return;
    }

    const versions = new Map<string, string>();
    for (const property of objectProperties(currentVersions)) {
        const key = propertyName(property);
        if (key)
            versions.set(key, property.initializer.getText(authoritySource));
    }

    // The active registry is a single authority per definition; accept the older
    // version-keyed shape too so a reintroduced second version is still rejected.
    const versionKeyed = variableDeclaration(authoritySource, "bindings");
    const declaration =
        versionKeyed ?? variableDeclaration(authoritySource, "authorities");
    const bindings = objectLiteral(declaration?.initializer);
    if (!bindings) {
        report(
            AUTHORITY_FILE,
            "bindings is not an object literal; the active definition registry is unreadable",
        );
        return;
    }

    const bindingKeys = new Set<string>();
    let total = 0;
    for (const property of objectProperties(bindings)) {
        const key = propertyName(property);
        if (!key) continue;
        bindingKeys.add(key);
        const value = unwrap(property.initializer);
        const nested =
            versionKeyed && ts.isObjectLiteralExpression(value)
                ? objectProperties(value)
                      .map(propertyName)
                      .filter((name): name is string => name !== undefined)
                : [];
        total += versionKeyed ? nested.length : 1;
        if (versionKeyed && nested.length !== 1)
            report(
                AUTHORITY_FILE,
                `binding ${key} declares ${nested.length} active versions; pre-production requires exactly 1`,
            );
        const declared = nested[0];
        const expected = versions.get(key);
        if (
            declared !== undefined &&
            expected !== undefined &&
            declared !== expected
        )
            report(
                AUTHORITY_FILE,
                `binding ${key} declares version ${declared} but currentVersions is ${expected}`,
            );
    }

    for (const key of versions.keys())
        if (!bindingKeys.has(key))
            report(
                AUTHORITY_FILE,
                `currentVersions defines ${key} with no active binding`,
            );
    for (const key of bindingKeys)
        if (!versions.has(key))
            report(
                AUTHORITY_FILE,
                `binding ${key} has no currentVersions entry`,
            );

    if (total !== EXPECTED_DEFINITION_COUNT)
        report(
            AUTHORITY_FILE,
            `expected ${EXPECTED_DEFINITION_COUNT} active version bindings, found ${total}`,
        );
}

function checkSupportedDefinitions(
    report: Report,
    catalogSource: ts.SourceFile,
) {
    const returned = returnedExpression(
        functionDeclaration(catalogSource, "supportedDefinitions"),
    );
    const unwrapped = returned ? unwrap(returned) : undefined;
    let count: number | undefined;
    if (
        unwrapped &&
        ts.isCallExpression(unwrapped) &&
        ts.isPropertyAccessExpression(unwrapped.expression)
    ) {
        const access = unwrapped.expression;
        const firstArg = unwrapped.arguments[0];
        if (
            ts.isIdentifier(access.expression) &&
            access.expression.text === "Object" &&
            access.name.text === "values" &&
            unwrapped.arguments.length === 1 &&
            firstArg &&
            ts.isCallExpression(firstArg) &&
            ts.isIdentifier(firstArg.expression) &&
            firstArg.expression.text === "definitions"
        ) {
            const definitions = objectLiteral(
                returnedExpression(
                    functionDeclaration(catalogSource, "definitions"),
                ),
            );
            count = definitions
                ? objectProperties(definitions).length
                : undefined;
        }
    } else if (unwrapped && ts.isArrayLiteralExpression(unwrapped)) {
        count = unwrapped.elements.length;
    }
    if (count === undefined) {
        report(
            CATALOG_FILE,
            "supportedDefinitions() return value is not an enumerable definition registry",
        );
        return;
    }
    if (count !== EXPECTED_DEFINITION_COUNT)
        report(
            CATALOG_FILE,
            `supportedDefinitions() returns ${count} definitions; expected ${EXPECTED_DEFINITION_COUNT}`,
        );
}

function readJson(path: string): Record<string, unknown> {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function checkSkillPackages(
    report: Report,
    root: string,
    sources: ReadonlyMap<string, ts.SourceFile>,
) {
    const packages = readJson(join(root, SKILL_PACKAGES_FILE)).packages;
    if (!Array.isArray(packages)) {
        report(SKILL_PACKAGES_FILE, "packages is not an array");
        return;
    }
    const referenced = new Set<string>();
    for (const file of DEFINITION_FILES) {
        const source = sources.get(file);
        if (!source) {
            report(file, "cannot parse agent definition file");
            continue;
        }
        for (const id of collectPackageIds(source)) referenced.add(id);
    }
    for (const entry of packages) {
        const id = entry && typeof entry === "object" ? entry.id : undefined;
        if (typeof id !== "string") {
            report(SKILL_PACKAGES_FILE, "package entry has no string id");
            continue;
        }
        if (!referenced.has(id))
            report(SKILL_PACKAGES_FILE, `orphan skill package: ${id}`);
    }
}

function checkInputProfiles(report: Report, root: string) {
    const profiles = readJson(join(root, PI_PROFILES_FILE));
    const catalog = readJson(join(root, PI_CATALOG_FILE));
    const retained = profiles.retainedProfiles;
    if (
        retained !== undefined &&
        retained !== null &&
        retained !== false &&
        !(
            (Array.isArray(retained) && retained.length === 0) ||
            (typeof retained === "object" &&
                !Array.isArray(retained) &&
                Object.keys(retained).length === 0)
        )
    )
        report(
            PI_PROFILES_FILE,
            "retainedProfiles must be empty or absent; superseded native profiles are not retained",
        );

    for (const field of ["profileCatalog", "generatedBy", "versions"]) {
        const left = JSON.stringify(profiles[field]);
        const right = JSON.stringify(catalog[field]);
        if (left !== right)
            report(
                PI_PROFILES_FILE,
                `${field} does not match ${PI_CATALOG_FILE}: ${left} vs ${right}`,
            );
    }
}

export function checkAgentRegistry(root: string): readonly Finding[] {
    const findings: Finding[] = [];
    const report: Report = (file, message) => findings.push({ file, message });
    const files = [AUTHORITY_FILE, CATALOG_FILE, ...DEFINITION_FILES].map(
        (file) => join(root, file),
    );
    const api = new API({ cwd: root });
    try {
        const snapshot = api.updateSnapshot({ openFiles: files });
        const sources = new Map<string, ts.SourceFile>();
        for (const file of files) {
            const project = snapshot.getDefaultProjectForFile(file);
            const source = project?.program.getSourceFile(file);
            if (!source) throw new Error(`Cannot parse ${file}`);
            sources.set(
                file.slice(root.length + 1).replaceAll("\\", "/"),
                source,
            );
        }
        const authoritySource = sources.get(AUTHORITY_FILE);
        const catalogSource = sources.get(CATALOG_FILE);
        if (!authoritySource || !catalogSource)
            throw new Error("Cannot resolve agent registry sources");
        checkVersions(report, authoritySource);
        checkSupportedDefinitions(report, catalogSource);
        checkSkillPackages(report, root, sources);
    } finally {
        api.close();
    }
    checkInputProfiles(report, root);
    return findings;
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    const results = checkAgentRegistry(process.cwd());
    for (const finding of results)
        console.error(`${finding.file} [agent-registry] ${finding.message}`);
    if (results.length) process.exitCode = 1;
    else console.log("Agent registry checks passed.");
}
