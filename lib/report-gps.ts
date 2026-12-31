/** Wait for a usable fix instead of stopping on the first coarse reading. */
export function captureReportGps(
    gps: Geolocation,
    onPosition: (position: GeolocationPosition) => void,
    onFailure: (code: number) => void,
) {
    let best: GeolocationPosition | undefined;
    let watchId: number | undefined;
    let stopped = false;
    const stop = () => {
        stopped = true;
        window.clearTimeout(timer);
        if (watchId !== undefined) gps.clearWatch(watchId);
    };
    const finish = (code: number) => {
        if (stopped) return;
        stop();
        if (best && code !== 1) onPosition(best);
        else onFailure(code);
    };
    // Browser timeouts may exclude time spent waiting for permission.
    const timer = window.setTimeout(() => finish(3), 15000);
    try {
        watchId = gps.watchPosition(
            position => {
                if (stopped || !Number.isFinite(position.coords.accuracy)) return;
                if (!best || position.coords.accuracy < best.coords.accuracy) best = position;
                if (position.coords.accuracy <= 100) finish(0);
            },
            error => finish(error.code),
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
        );
    } catch {
        finish(2);
    }
    return stop;
}
