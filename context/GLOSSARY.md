# Agentic Resilience Workbench Glossary

The shared vocabulary for preparing an inspectable analysis dossier on how agentic AI changes a US-listed technology company's economic position. Each term states what a concept is; [PRODUCT](../PRODUCT.md) owns the behavior and [TECH](TECH.md) owns enforcement and the code identifiers.

## Dossier and framing

**Analyst**:
The person who supplies the research intention, orients preparation and keeps final authority over analytical judgment.
_Avoid_: user, operator

**Dossier**:
The persistent unit of research created when the **Analyst** confirms a company, connecting the conversation, **Framing**, research and result.
_Avoid_: analysis dossier, case, project, workspace

**Research request**:
The intention the **Analyst** states when creating a **Dossier**, which the **Research partner** interprets to propose the **Research program**; it is not part of that program.
_Avoid_: research question, economic question, research angle, prompt

**Research program**:
The **Activity scope** and **Framed questions** that research will pursue, fixed by **Start research**.
_Avoid_: plan, research plan

**Activity scope**:
The economically relevant activity or workflow the **Dossier** examines, chosen with qualitative source-based justification.
_Avoid_: segment, business line

**Framed question**:
A precise, case-specific question in the **Research program** that research confronts with evidence and competing interpretations.
_Avoid_: decisive question, economic question, dimension, criterion

**Common foundation**:
The themes every **Research program** examines: position in the workflow, operational context and hard-to-reproduce dependencies, substitution or bypass paths, and consequences for value capture.
_Avoid_: fixed questions, questionnaire

**Launch mandate**:
The authorization fixed by **Start research** for bounded preparation, under source-selection rules, resource allowances and conditions for **Contextual interventions**.
_Avoid_: budget, run configuration

**Coverage preset**:
The documentary priority the **Analyst** selects for the **Launch mandate**: `Balanced`, `First-party depth` or `Independent scrutiny`; counter-evidence is sought under every preset.
_Avoid_: search level, source mix

**Analysis**:
The quota unit a **Dossier** consumes once, at **Start research**.
_Avoid_: credit, run

**Start research**:
The explicit **Analyst** decision that fixes the **Research program**, consumes one **Analysis** and begins **Source preparation**.
_Avoid_: kickoff, launch button

## Phases and agents

**Phase**:
A stage of the **Dossier**: **Framing**, **Source preparation**, **Investigation** or **Synthesis**.
_Avoid_: step, mission

**Framing**:
The **Phase** before **Start research** in which the **Research partner** and the **Analyst** shape the **Research program**.
_Avoid_: setup, planning

**Source preparation**:
The **Phase** in which the **Source researcher** collects, reads and controls **Documents** and organizes usable material under the **Launch mandate**, without deciding economic answers.
_Avoid_: Sources, corpus review, collection

**Investigation**:
The **Phase** in which the **Investigator** examines the prepared material across the **Framed questions** and proposes an **Appraisal** for each.
_Avoid_: analysis phase

**Synthesis**:
The **Phase** in which the **Synthesist** connects **Retained appraisals** into an economic interpretation.
_Avoid_: summary, report

**Agent**:
A specialized AI role with its own method and permitted operations, acting for the **Analyst** within a **Phase**.
_Avoid_: mission, bot, worker

**Research partner**:
The conversational **Agent** that accompanies the **Analyst** through every **Phase**, consults the **Dossier** and carries authorized requests to the other **Agents**.
_Avoid_: Workbench, Workbench Agent, assistant, chatbot

**Source researcher**:
The **Agent** that conducts documentary inquiry during **Source preparation**.
_Avoid_: Sources, Sources Agent

**Investigator**:
The **Agent** that contributes **Assertions** and proposes **Appraisals** during **Investigation**.
_Avoid_: Investigation Agent

**Synthesist**:
The **Agent** that builds the **Mechanism diagram** and **Reasoned note** during **Synthesis**.
_Avoid_: Synthesis Agent

## Conversation and authority

**Reply**:
The **Research partner**'s complete handling of one **Analyst** message, from its admission to the answer, possibly spanning several operations.
_Avoid_: turn, session

**Acknowledgement**:
The short text written on the **Research partner**'s side when it receives the opening message of a **Dossier**, saying what it understood. It answers nothing and proposes nothing.
_Avoid_: provisional answer, first answer

**Steer**:
Bringing an **Analyst** message into the **Reply** in progress instead of queuing it for the next one.
_Avoid_: interrupt

**Forwarded request**:
An **Analyst** request the **Research partner** passes to another **Agent** after **Start research**, which receives an explicit result, limit or explained inability.
_Avoid_: instruction, command

**Grant**:
An **Analyst**-created authorization that approves one kind of action automatically on a **Dossier** until revoked.
_Avoid_: permission, auto-approve

**Contextual intervention**:
A request for an **Analyst** decision on an important exception, while independent work continues.
_Avoid_: alert, interruption

## Documentary material

**Source**:
The producer of a **Document**, such as the issuer, a regulator or a publication; independence is judged between sources, not between domains.
_Avoid_: document, website

**Document**:
An identified publication from a **Source**.
_Avoid_: source, page, file

**Supplied reference**:
A public link the **Analyst** provides as a research input; it receives the same controls as any other **Document**.
_Avoid_: lead, evidence

**Search result**:
A **Document** found by discovery that has not been read.
_Avoid_: candidate, lead, source

**Capture**:
The exact content of a **Document** retained as observed at a given time.
_Avoid_: snapshot, copy

**Reading**:
An actual consultation of a **Capture**, preserving the representation consulted, **Passage** references and observed links.
_Avoid_: fetch, scrape

**Passage**:
A reproducible excerpt of a **Capture** cited as support. An excerpt shown in a search answer is not a passage.
_Avoid_: quote, chunk

**Documentary need**:
A piece of information sought during **Source preparation**, which can serve several **Framed questions** or common context and keeps its work, **Contributions**, **Documentary gaps** and **Unperformed work** apart.
_Avoid_: task, todo

**Contribution**:
What a **Document** brings to a **Documentary need**, drawn from **Passages** and typed as asserted fact, attributed argument, forecast or context.
_Avoid_: claim, finding (in this sense only; an examination or evaluation can still report findings)

**Documentary control**:
The check of whether the cited **Passages** support a **Contribution** as phrased, and of its **Permitted use**. It does not establish that the **Contribution** reports everything relevant in those **Passages**.
_Avoid_: validation, approval

**Permitted use**:
The use a **Contribution** may serve after **Documentary control**.
_Avoid_: score, rating

**Restriction**:
A scoped reason that lowers the **Permitted use** of a **Contribution** for a **Documentary need** or **Framed question**.
_Avoid_: objection, flag, rejection

**Documentary gap**:
Information still missing after it was sought.
_Avoid_: failure, missing data

**Unperformed work**:
Documentary work not carried out for technical or resource reasons, or a document the **Analyst** supplied or asked for that was not opened; it never shows that evidence is insufficient.
_Avoid_: unfinished work, gap

**Handoff**:
The system-validated delivery of prepared material with its limits from **Source preparation** to **Investigation**.
_Avoid_: completion, export

**Targeted discovery**:
A search the **Source researcher** requests for an existing **Documentary need** during **Source preparation**.
_Avoid_: ad-hoc search

**Follow-up search round**:
The single bounded documentary round the **Investigator** may request for shared needs that could change its **Appraisals**.
_Avoid_: complement phase, second pass

## Analysis and results

**Evidence inventory**:
The dossier-wide collection of useful context and sourced **Assertions**.
_Avoid_: corpus (it names the captured **Documents**, never this collection), database

**Assertion**:
An atomic sourced proposition in the **Evidence inventory**, carrying a **Claim class**.
_Avoid_: claim, fact

**Claim class**:
The epistemic status of an **Assertion**: `Fact`, `Inference`, `Hypothesis` or `Unknown`.
_Avoid_: confidence level

**Question use**:
The intended use of an **Assertion** for one **Framed question**, with its own rationale.
_Avoid_: link, mapping

**Evidence matrix**:
The inspectable view of **Assertions**, **Question uses**, **Passages**, supporting and opposing relations, controls and corrections.
_Avoid_: table, grid

**Appraisal**:
The **Investigator**'s reasoned assessment of one **Framed question**: scope, interpretation, support, assumptions, **Objections**, unknowns and confidence explanation.
_Avoid_: answer, proposed answer, score, dimension decision

**Objection**:
A counter-argument an **Appraisal** examines against its interpretation.
_Avoid_: restriction

**Justified insufficiency**:
The **Investigator**'s conclusion, after investigation, that the evidence supports no **Appraisal** for a **Framed question**; it is not an answer.
_Avoid_: no answer, failure

**Grouped appraisal review**:
The **Analyst**'s review of all **Appraisals** from **Investigation** at once, retaining, correcting or leaving each for follow-up.
_Avoid_: approval step

**Retained appraisal**:
The exact version of an **Appraisal** the **Analyst** retained, the only kind **Synthesis** may use.
_Avoid_: retained answer, approved answer

**Mechanism diagram**:
The reference result of **Synthesis**: economic relationships among actors and workflows, each one an analytical statement.
_Avoid_: chart, map

**Reasoned note**:
The text that develops the **Mechanism diagram**'s interpretation in greater depth.
_Avoid_: full brief, report

**Non-establishment finding**:
The **Synthesist**'s reasoned conclusion that the **Retained appraisals** support no defensible mechanism.
_Avoid_: failure
