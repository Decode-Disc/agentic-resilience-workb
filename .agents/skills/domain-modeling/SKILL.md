---
name: domain-modeling
description: Use when introducing, renaming or defining a domain concept, when a design discussion turns on what a project term means, or when writing or editing context/GLOSSARY.md.
---

# Domain Modeling

Keep one shared domain vocabulary in the [glossary](../../../context/GLOSSARY.md) and sharpen it while designing. Product, technical and interface documents describe behavior, enforcement and wording; the glossary owns what each domain term means. A concept that exists only as an implementation contract stays invisible when someone reasons about the product, so a capability or control can go unused simply because nobody can name it.

## When to Use

- A design, plan, brainstorm or review introduces a domain concept, or uses a term whose meaning is disputed, overloaded or absent from the glossary.
- Code, persisted state or a reference document uses a term in a way that contradicts the glossary.
- You write or edit `context/GLOSSARY.md`.

## When Not to Use

- Reading the glossary to use the established vocabulary needs no procedure.
- Analyst-facing copy follows the [analyst language reference](../workbench-frontend/references/analyst-language.md); it presents glossary concepts and defines no second vocabulary.
- General programming concepts (timeouts, error types, retries, caches) are not domain terms, even when the project relies on them heavily.

## Let the Product Direction Decide

Most terminology questions can be settled without asking the user, and every avoidable question costs attention the analyst workflow is meant to protect. The product direction decides what a term should mean: [PRODUCT.md](../../../PRODUCT.md) and [context/PROJECT.md](../../../context/PROJECT.md) state the vision, and [context/TECH.md](../../../context/TECH.md) states how it is enforced. Code and persisted state show what an earlier implementation did, which may be wrong; they are evidence of current behavior, never the authority for a definition. These references may still use names the glossary has replaced: take the meaning from them and the name from the glossary.

1. Check each term in play against the glossary. When usage conflicts with a definition, state the conflict with both meanings.
2. Replace a vague or overloaded term with a precise canonical one. Choose it from the product direction, and give the reason in one sentence.
3. Test the definition yourself with concrete edge cases: a boundary between two neighboring concepts, a state transition, a case the product excludes. Keep the cases that confirm the definition to yourself.
4. Compare the definition with the code and persisted state. When the implementation departs from the product direction, report it as a possible defect with its location; do not bend the definition to match the code.
5. Ask the user only when the product direction leaves a real ambiguity or a product decision open. Group those questions, give your recommended answer for each, and show the edge case that exposes the ambiguity.

## Name Each Concept Once

A name that covers several things forces every reader to guess which one is meant, and the guess spreads into designs, prompts and code. The aim is one name per concept, recognizable without knowing the implementation.

- Give each level its own name: a dossier phase, the agent acting in it, the interface section showing its result and the code identifier are different things, even when they belong together.
- Do not reuse the product name, a phase name or another glossary term for a different concept, and check a candidate against every `_Avoid_` list.
- Prefer a name that says what the concept is or does over internal shorthand; a term should be understandable from its name and one-sentence definition.
- Keep execution mechanics (missions, invocations, leases, retries) out of the glossary; they are implementation concepts owned by `context/TECH.md`.

## Update the Glossary

The glossary only helps if it records decisions while they are fresh. Batching updates loses the reasoning that settled each term.

- Add or revise a term in the same change that settles it: when the user decides it, or when an approved reference already determines it. A term that is only proposed stays out until it is settled.
- When a settled term replaces an earlier name, list the earlier name under `_Avoid_` and add the pair, with the code identifiers that keep the earlier name, to the "Domain terms in code" table in `context/TECH.md`.
- Write new text with glossary terms. When you edit a passage that still uses an earlier name, switch it to the glossary term; rename other passages only within an approved rename.
- Treat renaming text that reaches analyst-facing copy, model input or stored records as a code change of its own: it can require agent definition version bumps, regenerated input profiles, updated tests and browser verification. Keep stored identifiers unless that change renames them together with their records.
- When another reference redefines a glossary term, replace the definition there with the glossary term, and keep only that document's own behavior or enforcement contract.
- Remove terms the product no longer uses. Git history keeps the previous definitions.

Use this format, in English, with each definition on one physical line:

```md
# Agentic Resilience Workbench Glossary

{One or two sentences on what this domain covers.}

## {Cluster name, only when natural clusters exist}

**{Term}**:
{What it is, in one or two sentences, with related terms in bold such as **{Other term}**.}
_Avoid_: {synonym}, {synonym}
```

- Define what the concept is, not how the system implements it. Leave out field names, enum values, functions, files, versions and limits; those belong to `context/TECH.md`.
- Be opinionated: when several words name one concept, keep the best one and list the others under `_Avoid_`.
- Bold another glossary term when a definition mentions it, and let the sentence say how the two relate.

## Decisions Beyond Vocabulary

Some discussions settle more than a word. Architectural decision records follow the repository rules: create one only when the user explicitly asks for it. When a decision is hard to reverse, surprising without context and the result of a real trade-off, you may say that it meets that bar. Record current obligations in their owning reference rather than in the glossary.
