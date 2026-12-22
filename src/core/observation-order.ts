/** Stable storage order independent of the tab, timestamp ties, and locale. */
export function compareObservationOrder(
    a: { observedAt: number; handle: string },
    b: { observedAt: number; handle: string },
): number {
    return a.observedAt - b.observedAt || compareCodeUnits(a.handle, b.handle);
}

export function compareCodeUnits(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
