"use client";

import {
    AssistantRuntimeProvider,
    ComposerPrimitive,
    defaultDirectiveFormatter,
    type ThreadMessageLike,
    type TriggerAdapter,
    useExternalStoreRuntime,
} from "@assistant-ui/react";
import {
    $isDirectiveNode,
    type DirectiveChipProps,
    type DirectiveNode,
    LexicalComposerInput,
} from "@assistant-ui/react-lexical";
import type { api } from "@convex/_generated/api";
import { Cancel01Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import type { FunctionReturnType } from "convex/server";
import { $getRoot, $isElementNode, type EditorState } from "lexical";
import {
    type KeyboardEvent,
    type ReactNode,
    type RefObject,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import { CompanyFaviconAvatar } from "@/components/company-favicon-avatar";
import { ComposerSurface } from "@/components/composer/composer";
import Icon from "@/components/icon";
import { PaginationControls } from "@/components/pagination-controls";
import { Button } from "@/components/ui/button";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupInput,
} from "@/components/ui/input-group";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/components/ui/popover";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { researchRequestLengthNotice } from "@/lib/presentation/research-copy";
import { cn } from "@/lib/utils";
import {
    EarlyQuestionField,
    ResumeCaret,
    useEarlyQuestionField,
} from "./early-question-field";
import styles from "./research-composer.module.css";
import type { CompanyCandidate, CompanySearch } from "./use-company-search";

type SelectedCompany = Pick<
    FunctionReturnType<
        typeof api.companyResolutionActions.preflight
    >["company"],
    "legalName" | "ticker" | "cik"
>;

const COMPANY_DIRECTIVE = "company";
/** Marks editor changes made by the composer itself, so they are not read as the analyst removing the company. */
const SYSTEM_EDIT_TAG = "start-company-block";
/** Tag assistant-ui uses when it copies runtime text into the editor. */
const RUNTIME_SYNC_TAG = "aui-sync";
const NO_MESSAGES: ThreadMessageLike[] = [];

/**
 * The research request sent at launch: the analyst's sentence with any company block written as the
 * company's legal name, whitespace left by removed blocks collapsed.
 */
export function researchRequestText(composerText: string) {
    return defaultDirectiveFormatter
        .parse(composerText)
        .map((segment) =>
            segment.kind === "text" ? segment.text : segment.label,
        )
        .join("")
        .replace(/[^\S\n]+/g, " ")
        .replace(/ *\n */g, "\n")
        .trim();
}

/**
 * Start composer: one question field where `@` inserts the company as an atomic block, and a
 * company slot on its own row above it. Both open the same company search; selection, launch and
 * admission stay with the consumer.
 */
export function ResearchComposerView({
    value,
    onValueChange,
    placeholder,
    inputRef,
    company,
    selectingCik,
    selectionError,
    search,
    onSelectCompany,
    onRemoveCompany,
    slotOpen,
    onSlotOpenChange,
    toolbar,
}: {
    value: string;
    onValueChange: (value: string) => void;
    placeholder: string;
    /** Receives the editable element, e.g. to reveal a filled preset. */
    inputRef?: RefObject<HTMLElement | null>;
    company: SelectedCompany | null;
    selectingCik: string | null;
    selectionError: string | null;
    search: CompanySearch;
    /** Resolves to whether the company became the dossier's company. */
    onSelectCompany: (candidate: CompanyCandidate) => Promise<boolean>;
    onRemoveCompany: () => void;
    slotOpen: boolean;
    onSlotOpenChange: (open: boolean) => void;
    toolbar: ReactNode;
}) {
    const runtime = useExternalStoreRuntime({
        messages: NO_MESSAGES,
        convertMessage: (message: ThreadMessageLike) => message,
        onNew: async () => {},
    });
    const changeHandler = useRef(onValueChange);
    changeHandler.current = onValueChange;
    const applyingValue = useRef(false);
    useEffect(() => {
        if (runtime.thread.composer.getState().text === value) return;
        applyingValue.current = true;
        runtime.thread.composer.setText(value);
        applyingValue.current = false;
    }, [runtime, value]);
    useEffect(
        () =>
            runtime.thread.composer.unstable_on("textChange", ({ text }) => {
                if (!applyingValue.current) changeHandler.current(text);
            }),
        [runtime],
    );

    const lengthNotice = researchRequestLengthNotice(
        researchRequestText(value).length,
    );
    const early = useEarlyQuestionField(onValueChange);
    const [pendingCik, setPendingCik] = useState<string | null>(null);
    const [mentionOpen, setMentionOpen] = useState(false);
    const fieldRef = useRef<HTMLDivElement>(null);
    const mention = useRef<MentionState>({
        lastAt: null,
        dismissedAt: null,
        close: () => {},
    });
    const matcher = useMemo(() => companyMentionMatcher(mention.current), []);
    /** Rejects the current `@` so the list stays closed while the analyst keeps typing after it. */
    const dismissMention = () => {
        mention.current.dismissedAt = mention.current.lastAt;
        mention.current.close();
    };
    const selectFromMention = async (cik: string) => {
        const candidate = search.candidates.find((entry) => entry.cik === cik);
        if (!candidate) return;
        setPendingCik(cik);
        await onSelectCompany(candidate);
        setPendingCik(null);
    };
    const mentionKeys = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
            mention.current.dismissedAt = mention.current.lastAt;
            return;
        }
        if (event.key !== "PageDown" && event.key !== "PageUp") return;
        const next = search.page + (event.key === "PageDown" ? 1 : -1);
        if (next < 1 || next > search.pageCount) return;
        event.preventDefault();
        search.setPage(next);
    };

    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <ComposerPrimitive.TriggerPopoverRoot>
                <ComposerSurface
                    context={
                        <CompanySlot
                            company={company}
                            selectingCik={selectingCik}
                            selectionError={selectionError}
                            search={search}
                            open={slotOpen}
                            onOpenChange={onSlotOpenChange}
                            onSelect={(candidate) =>
                                void onSelectCompany(candidate)
                            }
                            onRemove={onRemoveCompany}
                        />
                    }
                    footer={toolbar}
                    input={
                        <>
                            {/* biome-ignore lint/a11y/noStaticElementInteractions: observes focus leaving the editor it wraps to close the `@` list; not a control. */}
                            <div
                                ref={fieldRef}
                                className={styles.field}
                                onKeyDownCapture={
                                    mentionOpen ? mentionKeys : undefined
                                }
                                onBlur={(event) => {
                                    if (
                                        mentionOpen &&
                                        !event.currentTarget.contains(
                                            event.relatedTarget,
                                        )
                                    )
                                        dismissMention();
                                }}>
                                {early.editorReady ? (
                                    <LexicalComposerInput
                                        ref={(wrapper) => {
                                            if (inputRef)
                                                inputRef.current =
                                                    wrapper?.querySelector<HTMLElement>(
                                                        "[contenteditable]",
                                                    ) ?? null;
                                        }}
                                        submitMode="none"
                                        cancelOnEscape={false}
                                        placeholder={placeholder}
                                        aria-label="Research request"
                                        directiveChip={CompanyBlock}
                                        className={styles.editor}>
                                        <CompanyBlockPlugin
                                            allowedCik={
                                                pendingCik ??
                                                company?.cik ??
                                                null
                                            }
                                            onAnalystRemoved={onRemoveCompany}
                                        />
                                        <ResumeCaret caret={early.caret} />
                                    </LexicalComposerInput>
                                ) : (
                                    <EarlyQuestionField
                                        fieldRef={early.fieldRef}
                                        placeholder={placeholder}
                                        defaultValue={value}
                                    />
                                )}
                                <CompanyMentionPopover
                                    company={company}
                                    search={search}
                                    matcher={matcher}
                                    mention={mention.current}
                                    anchorRef={fieldRef}
                                    onOpenChange={setMentionOpen}
                                    onInserted={(cik) =>
                                        void selectFromMention(cik)
                                    }
                                />
                            </div>
                            {lengthNotice ? (
                                <div className={styles.lengthNotice}>
                                    {lengthNotice.correction ? (
                                        <p role="alert">
                                            {lengthNotice.correction}
                                        </p>
                                    ) : null}
                                    <span
                                        data-over={
                                            lengthNotice.correction
                                                ? true
                                                : undefined
                                        }>
                                        {lengthNotice.count}
                                    </span>
                                </div>
                            ) : null}
                        </>
                    }
                />
            </ComposerPrimitive.TriggerPopoverRoot>
        </AssistantRuntimeProvider>
    );
}

function CompanyBlock({ label }: DirectiveChipProps) {
    return <span className={styles.block}>{label}</span>;
}

function companyBlocks(): DirectiveNode[] {
    const blocks: DirectiveNode[] = [];
    for (const paragraph of $getRoot().getChildren()) {
        if (!$isElementNode(paragraph)) continue;
        for (const child of paragraph.getChildren())
            if ($isDirectiveNode(child)) blocks.push(child);
    }
    return blocks;
}

function countBlocks(state: EditorState) {
    return state.read(() => companyBlocks().length);
}

/**
 * Keeps the editor consistent with the dossier's single company: blocks for any other company are
 * removed (including one left by a selection that failed), and the analyst deleting the last block
 * removes the company.
 */
function CompanyBlockPlugin({
    allowedCik,
    onAnalystRemoved,
}: {
    allowedCik: string | null;
    onAnalystRemoved: () => void;
}) {
    const [editor] = useLexicalComposerContext();
    const removed = useRef(onAnalystRemoved);
    removed.current = onAnalystRemoved;
    useEffect(
        () =>
            editor.registerUpdateListener(
                ({ editorState, prevEditorState, tags }) => {
                    if (tags.has(SYSTEM_EDIT_TAG) || tags.has(RUNTIME_SYNC_TAG))
                        return;
                    if (
                        countBlocks(prevEditorState) > 0 &&
                        countBlocks(editorState) === 0
                    )
                        removed.current();
                },
            ),
        [editor],
    );
    useEffect(() => {
        editor.update(
            () => {
                let kept = false;
                for (const block of companyBlocks().reverse()) {
                    if (!kept && block.getDirectiveItem().id === allowedCik)
                        kept = true;
                    else block.remove();
                }
            },
            { tag: SYSTEM_EDIT_TAG },
        );
    }, [editor, allowedCik]);
    return null;
}

type MentionState = {
    /** Offset of the `@` the list is open for. */
    lastAt: number | null;
    /** Offset of an `@` the analyst dismissed; it stays plain text. */
    dismissedAt: number | null;
    close: () => void;
};

/**
 * `@` at the start or after a space, up to the caret on the same line, so names, tickers and SEC
 * URLs all search. An `@` followed by a space, or one the analyst dismissed, stays plain text.
 */
function companyMentionMatcher(state: MentionState) {
    return (text: string, _char: string, cursor: number) => {
        if (state.dismissedAt !== null && text[state.dismissedAt] !== "@")
            state.dismissedAt = null;
        const before = text.slice(0, cursor);
        const at = before.lastIndexOf("@");
        if (at < 0 || (at > 0 && !/\s/.test(before[at - 1] ?? ""))) return null;
        if (at === state.dismissedAt) return null;
        const query = before.slice(at + 1);
        if (/^\s/.test(query) || query.includes("\n")) return null;
        state.lastAt = at;
        return { query, offset: at, endOffset: cursor };
    };
}

function CompanyMentionPopover({
    company,
    search,
    matcher,
    mention,
    anchorRef,
    onOpenChange,
    onInserted,
}: {
    company: SelectedCompany | null;
    search: CompanySearch;
    matcher: ReturnType<typeof companyMentionMatcher>;
    mention: MentionState;
    anchorRef: RefObject<HTMLDivElement | null>;
    onOpenChange: (open: boolean) => void;
    onInserted: (cik: string) => void;
}) {
    const items = search.pageItems;
    const adapter = useMemo<TriggerAdapter>(() => {
        const triggerItems = items.map((candidate) => ({
            id: candidate.cik,
            type: COMPANY_DIRECTIVE,
            label: candidate.legalName,
            description: candidate.ticker,
        }));
        return {
            categories: () => [],
            categoryItems: () => [],
            search: () => triggerItems,
        };
    }, [items]);
    return (
        <ComposerPrimitive.TriggerPopover
            char="@"
            adapter={adapter}
            isLoading={search.status === "searching"}
            matcher={matcher}
            aria-label="Company to investigate"
            className={styles.mentionPopover}>
            <ComposerPrimitive.TriggerPopover.Directive
                onInserted={(item) => onInserted(item.id)}
            />
            <MentionQuery
                onQuery={search.setQuery}
                onOpenChange={onOpenChange}
                mention={mention}
                anchorRef={anchorRef}
            />
            <MentionPanel>
                <p className={styles.popoverHeading}>
                    Company to investigate
                    {company ? (
                        <span> · Replaces {company.legalName}</span>
                    ) : null}
                </p>
                <CompanySearchResults
                    search={search}
                    keepFocus
                    rows={
                        <ComposerPrimitive.TriggerPopoverItems>
                            {(triggerItems) =>
                                triggerItems.map((item, index) => {
                                    const candidate = items.find(
                                        (entry) => entry.cik === item.id,
                                    );
                                    return candidate ? (
                                        <ComposerPrimitive.TriggerPopoverItem
                                            key={item.id}
                                            item={item}
                                            index={index}
                                            className={styles.option}
                                            onMouseDown={(event) =>
                                                event.preventDefault()
                                            }>
                                            <CompanyCandidateLabel
                                                company={candidate}
                                                selecting={false}
                                            />
                                        </ComposerPrimitive.TriggerPopoverItem>
                                    ) : null;
                                })
                            }
                        </ComposerPrimitive.TriggerPopoverItems>
                    }
                />
            </MentionPanel>
        </ComposerPrimitive.TriggerPopover>
    );
}

/** The trigger popover keeps its children mounted while closed so its behavior stays registered; only show content while open. */
function MentionPanel({ children }: { children: ReactNode }) {
    const { open } = ComposerPrimitive.unstable_useTriggerPopoverScopeContext();
    return open ? children : null;
}

/**
 * Feeds the `@` query into the shared company search while the mention list is open, exposes the
 * list's close action, and anchors the list under the `@` being typed.
 */
function MentionQuery({
    onQuery,
    onOpenChange,
    mention,
    anchorRef,
}: {
    onQuery: (query: string) => void;
    onOpenChange: (open: boolean) => void;
    mention: MentionState;
    anchorRef: RefObject<HTMLDivElement | null>;
}) {
    const { open, query, close } =
        ComposerPrimitive.unstable_useTriggerPopoverScopeContext();
    mention.close = close;
    const handlers = useRef({ onQuery, onOpenChange });
    handlers.current = { onQuery, onOpenChange };
    const anchorLeft = useRef<number | null>(null);
    useEffect(() => {
        if (!open) {
            anchorLeft.current = null;
            return;
        }
        handlers.current.onQuery(query);
        const field = anchorRef.current;
        const caret = caretRect();
        if (!field || !caret) return;
        const bounds = field.getBoundingClientRect();
        // The list keeps the horizontal position of the `@` while its line wraps or grows.
        anchorLeft.current ??= caret.left - bounds.left;
        field.style.setProperty("--mention-left", `${anchorLeft.current}px`);
        field.style.setProperty(
            "--mention-top",
            `${caret.bottom - bounds.top}px`,
        );
    }, [open, query, anchorRef]);
    useEffect(() => {
        handlers.current.onOpenChange(open);
        return () => handlers.current.onOpenChange(false);
    }, [open]);
    return null;
}

/** The caret's on-screen box, or null when the browser cannot place it. */
function caretRect() {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return rect.height > 0 ? rect : null;
}

/** Status, results and paging shared by the `@` list and the company slot. */
function CompanySearchResults({
    search,
    rows,
    keepFocus = false,
}: {
    search: CompanySearch;
    rows: ReactNode;
    /** Keeps focus in the question while the analyst uses the `@` list. */
    keepFocus?: boolean;
}) {
    const holdFocus = keepFocus
        ? (event: { preventDefault: () => void }) => event.preventDefault()
        : undefined;
    const message = (() => {
        switch (search.status) {
            case "idle":
                return "Enter a company name, ticker, CIK, or SEC URL.";
            case "preparing":
                return "Preparing your research workspace…";
            case "searching":
                return search.candidates.length > 0
                    ? null
                    : "Searching companies…";
            case "empty":
                return `No company in the SEC list matches “${search.query.trim()}”. Try the ticker, CIK, or an SEC URL.`;
            default:
                return null;
        }
    })();
    if (search.status === "failed")
        return (
            <div role="alert" className={styles.searchMessage}>
                <p>Company search is unavailable right now.</p>
                <p className={styles.searchHint}>
                    Your question is kept.{" "}
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className={styles.retry}
                        onMouseDown={holdFocus}
                        onClick={search.retry}>
                        Try again
                    </Button>
                </p>
            </div>
        );
    if (message)
        return (
            <p
                role="status"
                aria-busy={search.status === "searching"}
                className={cn(
                    styles.searchMessage,
                    search.status !== "empty" && styles.searchHint,
                )}>
                {message}
            </p>
        );
    return (
        <>
            {rows}
            <div className={styles.searchFooter}>
                {search.status === "searching" ? (
                    <span role="status">Searching companies…</span>
                ) : (
                    <span>{search.resultLabel}</span>
                )}
                {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps the question focused while paging the `@` list. */}
                <div onMouseDown={holdFocus}>
                    <PaginationControls
                        page={search.page}
                        pageCount={search.pageCount}
                        onPageChange={search.setPage}
                        siblingCount={0}
                        ariaLabel="Company search result pages"
                        className="mx-0 w-auto justify-end"
                    />
                </div>
            </div>
        </>
    );
}

function CompanySlot({
    company,
    selectingCik,
    selectionError,
    search,
    open,
    onOpenChange,
    onSelect,
    onRemove,
}: {
    company: SelectedCompany | null;
    selectingCik: string | null;
    selectionError: string | null;
    search: CompanySearch;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSelect: (candidate: CompanyCandidate) => void;
    onRemove: () => void;
}) {
    return (
        <div className={styles.slotRow}>
            <Popover open={open} onOpenChange={onOpenChange}>
                {company ? (
                    <span className={styles.selected}>
                        <PopoverTrigger
                            render={
                                <button
                                    type="button"
                                    className={styles.selectedTrigger}
                                    aria-label={`Change company: ${company.legalName}`}
                                />
                            }>
                            <span className={styles.ticker}>
                                {company.ticker}
                            </span>
                            <span className={styles.selectedName}>
                                {company.legalName}
                            </span>
                        </PopoverTrigger>
                        <button
                            type="button"
                            aria-label="Remove selected company"
                            className={styles.remove}
                            onClick={onRemove}>
                            <Icon iconNode={Cancel01Icon} size={12} />
                        </button>
                    </span>
                ) : (
                    <PopoverTrigger
                        render={
                            <button
                                type="button"
                                className={styles.slot}
                                aria-label="Choose the company to investigate"
                            />
                        }>
                        <span aria-hidden="true">+</span> Company
                    </PopoverTrigger>
                )}
                <PopoverContent
                    align="start"
                    sideOffset={6}
                    className={styles.slotPanel}>
                    <CompanySlotSearch
                        search={search}
                        company={company}
                        selectingCik={selectingCik}
                        onSelect={onSelect}
                    />
                </PopoverContent>
            </Popover>
            {selectingCik ? (
                <span role="status" className="sr-only">
                    Selecting company…
                </span>
            ) : null}
            {selectionError ? (
                <p role="alert" className={styles.slotError}>
                    {selectionError}
                </p>
            ) : null}
        </div>
    );
}

function CompanySlotSearch({
    search,
    company,
    selectingCik,
    onSelect,
}: {
    search: CompanySearch;
    company: SelectedCompany | null;
    selectingCik: string | null;
    onSelect: (candidate: CompanyCandidate) => void;
}) {
    const listId = useId();
    const [active, setActive] = useState(0);
    const items = search.pageItems;
    const activeIndex = Math.min(active, Math.max(items.length - 1, 0));
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!items.length) return;
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((activeIndex + step + items.length) % items.length);
        } else if (event.key === "PageDown" || event.key === "PageUp") {
            const next = search.page + (event.key === "PageDown" ? 1 : -1);
            if (next < 1 || next > search.pageCount) return;
            event.preventDefault();
            setActive(0);
            search.setPage(next);
        } else if (event.key === "Enter") {
            const candidate = items[activeIndex];
            if (!candidate) return;
            event.preventDefault();
            onSelect(candidate);
        }
    };
    return (
        <div className={styles.slotSearch}>
            <p className={styles.popoverHeading}>
                Company to investigate
                {company ? <span> · Replaces {company.legalName}</span> : null}
            </p>
            <InputGroup>
                <InputGroupAddon>
                    <Icon
                        iconNode={Search01Icon}
                        size={15}
                        className="text-muted-foreground"
                    />
                </InputGroupAddon>
                <InputGroupInput
                    value={search.query}
                    onChange={(event) => {
                        setActive(0);
                        search.setQuery(event.target.value);
                    }}
                    onKeyDown={onKeyDown}
                    placeholder="Name, ticker, CIK, or SEC URL"
                    aria-label="Company search"
                    role="combobox"
                    aria-expanded={items.length > 0}
                    aria-controls={listId}
                    aria-activedescendant={
                        items[activeIndex]
                            ? `${listId}-${items[activeIndex].cik}`
                            : undefined
                    }
                    autoComplete="off"
                />
            </InputGroup>
            <CompanySearchResults
                search={search}
                rows={
                    <div
                        role="listbox"
                        id={listId}
                        aria-label="Company search results"
                        className={styles.options}>
                        {items.map((candidate, index) => (
                            <div
                                key={candidate.cik}
                                id={`${listId}-${candidate.cik}`}
                                role="option"
                                tabIndex={-1}
                                aria-selected={index === activeIndex}
                                data-highlighted={
                                    index === activeIndex ? "" : undefined
                                }
                                className={styles.option}
                                onMouseEnter={() => setActive(index)}
                                onClick={() => onSelect(candidate)}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter")
                                        onSelect(candidate);
                                }}>
                                <CompanyCandidateLabel
                                    company={candidate}
                                    selecting={selectingCik === candidate.cik}
                                />
                            </div>
                        ))}
                    </div>
                }
            />
        </div>
    );
}

export function CompanyCandidateLabel({
    company,
    selecting,
}: {
    company: CompanyCandidate;
    selecting: boolean;
}) {
    return (
        <span className="flex min-w-0 items-center gap-3 pr-2">
            <CompanyFaviconAvatar company={company} />
            <Tooltip>
                <TooltipTrigger
                    render={
                        <span className="min-w-0 flex-1">
                            <span className="block max-w-60 md:max-w-80 truncate font-medium text-foreground">
                                {company.legalName}
                            </span>
                            <span className="mt-0.5 block font-mono text-[10px] text-muted-foreground">
                                {company.ticker} · {company.exchange} · CIK{" "}
                                {company.cik}
                            </span>
                        </span>
                    }
                />
                <TooltipContent>
                    <p>{company.legalName}</p>
                </TooltipContent>
            </Tooltip>
            {selecting ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                    Selecting…
                </span>
            ) : null}
        </span>
    );
}
