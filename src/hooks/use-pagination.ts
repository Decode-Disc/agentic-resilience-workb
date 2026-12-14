import { useCallback, useMemo, useState } from "react";

export interface UsePaginationOptions<Item> {
    items: ReadonlyArray<Item>;
    pageSize: number;
    resetKey?: unknown;
}

export interface UsePaginationResult<Item> {
    page: number;
    pageCount: number;
    pageItems: Array<Item>;
    setPage: (page: number) => void;
}

export function usePagination<Item>({
    items,
    pageSize,
    resetKey,
}: UsePaginationOptions<Item>): UsePaginationResult<Item> {
    if (!Number.isInteger(pageSize) || pageSize < 1) {
        throw new Error("Pagination pageSize must be a positive integer");
    }

    const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
    const [page, setPageState] = useState(1);
    const [appliedResetKey, setAppliedResetKey] = useState(resetKey);
    // Reset and clamp while rendering, not in an effect: an effect commits a frame late, so a page the
    // analyst picks right after new items arrive would be overwritten by the pending reset.
    if (!Object.is(appliedResetKey, resetKey)) {
        setAppliedResetKey(resetKey);
        setPageState(1);
    } else if (page > pageCount) {
        setPageState(pageCount);
    }

    const setPage = useCallback(
        (nextPage: number) => {
            if (!Number.isFinite(nextPage)) {
                return;
            }
            setPageState(
                Math.min(Math.max(Math.trunc(nextPage), 1), pageCount),
            );
        },
        [pageCount],
    );

    const pageItems = useMemo(() => {
        const start = (page - 1) * pageSize;
        return items.slice(start, start + pageSize);
    }, [items, page, pageSize]);

    return { page, pageCount, pageItems, setPage };
}
