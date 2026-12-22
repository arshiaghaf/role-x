/** Expected Chrome extension reloads invalidate the old isolated world APIs. */
export function isExtensionContextInvalidated(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('message' in error)) return false;
    return typeof error.message === 'string' && /^Extension context invalidated\.?$/i.test(error.message.trim());
}

/** Per-session API boundary. Native page/DOM errors are never blanket-caught. */
export class ExtensionContext {
    private alive = true;
    constructor(private readonly onInvalidated: () => void) {}
    get active(): boolean { return this.alive; }
    /** Explicit session disposal must fence awaited helpers just like expiry. */
    deactivate(): void { this.alive = false; }
    private handle(error: unknown): boolean {
        if (!isExtensionContextInvalidated(error)) return false;
        if (this.alive) { this.alive = false; this.onInvalidated(); }
        return true;
    }
    run<T>(operation: () => T): T | undefined {
        if (!this.alive) return undefined;
        try { return operation(); }
        catch (error) { if (!this.handle(error)) throw error; }
    }
    async runAsync<T>(operation: () => T | PromiseLike<T>): Promise<T | undefined> {
        if (!this.alive) return undefined;
        try {
            const result = await operation();
            return this.alive ? result : undefined;
        } catch (error) { if (!this.handle(error)) throw error; }
    }
    /** Cleanup still attempts listener removal after shutdown; Chrome may reject it. */
    cleanup(operation: () => void): void {
        try { operation(); }
        catch (error) { if (!this.handle(error)) throw error; }
    }
}
