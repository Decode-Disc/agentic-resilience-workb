/** The self-hosted preview service coordinates; both browser previews and readiness read them here. */
export function readPreviewService():
    | { url: string; secret: string }
    | undefined {
    const url = process.env.PREVIEW_SERVICE_URL?.trim();
    const secret = process.env.PREVIEW_SERVICE_SECRET?.trim();
    return url && secret ? { url, secret } : undefined;
}

export function previewServiceConfigured(): boolean {
    return readPreviewService() !== undefined;
}

/** Which preview variables are absent, for the administrator readiness detail. */
export function missingPreviewVariables(): Array<string> {
    const missing: Array<string> = [];
    if (!process.env.PREVIEW_SERVICE_URL?.trim())
        missing.push("PREVIEW_SERVICE_URL");
    if (!process.env.PREVIEW_SERVICE_SECRET?.trim())
        missing.push("PREVIEW_SERVICE_SECRET");
    return missing;
}
