type ObservationOrderKey = { observedAt: number; handle: string };

/** Stable storage order independent of the tab, timestamp ties, and locale. */
export function compareObservationOrder(
    a: ObservationOrderKey,
    b: ObservationOrderKey,
): number {
    return a.observedAt - b.observedAt || compareCodeUnits(a.handle, b.handle);
}

export function compareCodeUnits(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
