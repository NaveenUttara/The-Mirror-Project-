import { useEffect, useState } from 'react';
import { captureReportGps } from '@/lib/report-gps';
import { distanceBetweenCoordinatesMeters } from '@/lib/location-distance';
import { formatMessage, t, type Language } from './i18n';

type Reading = { metres: number; accuracy: number } | 'denied' | 'unavailable' | null;

// The phone position is used only for this display, never for the report pin.
export default function PhotoDistance({ latitude, longitude, language }: {
    latitude: number; longitude: number; language: Language;
}) {
    const copy = t(language);
    const [reading, setReading] = useState<Reading>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!navigator.geolocation) return;
        return captureReportGps(navigator.geolocation, ({ coords }) => {
            setReading({
                metres: distanceBetweenCoordinatesMeters(latitude, longitude, coords.latitude, coords.longitude),
                accuracy: coords.accuracy,
            });
        }, code => setReading(code === 1 ? 'denied' : 'unavailable'));
    }, [latitude, longitude, attempt]);

    const distance = reading && typeof reading === 'object'
        ? reading.metres < 1000
            ? Math.round(reading.metres) + ' m'
            : (reading.metres / 1000).toFixed(2) + ' km'
        : null;

    return (
        <div className="location-lock card" role="status">
            <strong>{copy.distanceTitle}</strong>
            {!navigator.geolocation || reading === 'unavailable' ? copy.distanceUnavailable
                : reading === 'denied' ? copy.distanceDenied
                : reading ? formatMessage(copy.distanceResult, { distance: distance!, accuracy: Math.ceil(reading.accuracy) })
                : copy.waitingGps}
            <small>{copy.distanceNote}</small>
            {reading && <button className="secondary full-width" type="button" onClick={() => {
                setReading(null);
                setAttempt(value => value + 1);
            }}>{copy.refreshDistance}</button>}
        </div>
    );
}
