import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OWNERS = ["src/components/chat/", "src/components/composer/"];
const CSS_STRINGS = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/;
const COMMENTS_OR_STRINGS = new RegExp(
    `/\\*[\\s\\S]*?\\*/|${CSS_STRINGS.source}`,
    "g",
);
const RULE_TOKENS = new RegExp(
    `${CSS_STRINGS.source}|\\\\[\\s\\S]|[()[\\]{};]`,
    "g",
);
const SELECTOR_TOKENS = new RegExp(
    `\\[(?:${CSS_STRINGS.source}|[^\\]"'])*\\]|${CSS_STRINGS.source}|\\\\[\\s\\S]|\\.chat-[\\w-]*`,
    "g",
);
const ATTRIBUTE_SELECTOR =
    /^\[\s*([\w-]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?/;

function selectsConversationInternal(selector: string): boolean {
    if (selector.startsWith(".chat-")) return true;
    const attribute = ATTRIBUTE_SELECTOR.exec(selector);
    if (!attribute) return false;
    const [, name = "", operator, doubleQuoted, singleQuoted, unquoted] =
        attribute;
    const value = doubleQuoted ?? singleQuoted ?? unquoted ?? "";
    if (name.startsWith("data-composer-")) return true;
    if (name === "class") return operator === "~=" && value.startsWith("chat-");
    return (
        name === "data-slot" &&
        (value.startsWith("conversation-") ||
            value.startsWith("prompt-composer-") ||
            value.startsWith("agent-question") ||
            value === "message-content")
    );
}

/** Inspect CSS rule preludes, including nested rules, while leaving declaration values and comments alone. */
export function findConversationSelectors(css: string) {
    const source = css.replace(COMMENTS_OR_STRINGS, (token) =>
        token.startsWith("/*") ? token.replace(/[^\r\n]/g, " ") : token,
    );
    const findings: { line: number; selector: string }[] = [];
    let start = 0;
    let depth = 0;
    for (const { 0: token, index } of source.matchAll(RULE_TOKENS)) {
        if (token === "(" || token === "[") depth += 1;
        if (token === ")" || token === "]") depth -= 1;
        if (depth !== 0) continue;
        if (token === "{") {
            const prelude = source.slice(start, index);
            const trimmed = prelude.trimStart();
            if (!trimmed.startsWith("@") || /^@scope\b/i.test(trimmed)) {
                for (const match of prelude.matchAll(SELECTOR_TOKENS)) {
                    const selector = match[0];
                    if (selectsConversationInternal(selector)) {
                        const line = source
                            .slice(0, start + match.index)
                            .split(/\r\n|\r|\n/).length;
                        findings.push({ line, selector });
                    }
                }
            }
        }
        if (token === "{" || token === "}" || token === ";") start = index + 1;
    }
    return findings;
}

function main() {
    const paths = execFileSync(
        "git",
        [
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            "*.css",
        ],
        { encoding: "utf8" },
    ).split("\0");
    for (const path of new Set(paths.sort())) {
        if (!path || OWNERS.some((owner) => path.startsWith(owner))) continue;
        if (!existsSync(path) || !lstatSync(path).isFile()) continue;
        const css = readFileSync(path, "utf8");
        for (const { line, selector } of findConversationSelectors(css)) {
            console.error(
                `${path}:${line}: ${selector} selects a shared conversation internal. Use the component's layout contract.`,
            );
            process.exitCode = 1;
        }
    }
    if (!process.exitCode) console.log("Conversation style ownership passed.");
}

if (
    process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    main();
}
