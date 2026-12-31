'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import {
    formatMessage,
    getStoredLanguage,
    LANGUAGE_STORAGE_KEY,
    t,
    translateSeverity,
    translateStatus,
    type Language,
} from './i18n';
import { PHOTO_EXIF_ASSUMED_ACCURACY_METERS, readPhotoExifLocation } from '@/lib/photo-exif';
import ReportMap, { googleMapsUrl } from './ReportMap';
import { captureReportGps } from '@/lib/report-gps';
import PhotoDistance from './PhotoDistance';
import './mirror.css';

type PhotoPickOrigin = 'camera' | 'upload';
type LocationSource = 'device' | 'photo_exif';

type PageId = 'home' | 'login' | 'dashboard' | 'report' | 'success' | 'impact';
type LegalType = 'terms' | 'privacy';
type LocationPermissionState = 'idle' | 'requesting' | 'granted' | 'denied' | 'unavailable';
type CitizenReport = {
    reportId: string;
    potholePublicId: string;
    latitude: number;
    longitude: number;
    severity: string;
    status: string;
    submittedAt: string;
    photoUrl: string | null;
    afterPhotoUrl?: string | null;
};
type PublicImpact = {
    totalReports: number;
    underReview: number;
    inProgress: number;
    repaired: number;
    issues: PublicIssue[];
};
type PublicIssue = {
    id: string;
    latitude: number;
    longitude: number;
    severity: 'low' | 'medium' | 'high' | 'critical';
    status: string;
};

const MAX_REPORT_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_PHOTO_BYTES = 3.75 * 1024 * 1024;

async function compressReportPhoto(file: File): Promise<File> {
    const objectUrl = URL.createObjectURL(file);
    try {
        const image = new window.Image();
        image.src = objectUrl;
        await image.decode();

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not prepare photograph');

        let scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight));
        for (let dimensionAttempt = 0; dimensionAttempt < 5; dimensionAttempt += 1) {
            canvas.width = Math.round(image.naturalWidth * scale);
            canvas.height = Math.round(image.naturalHeight * scale);
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);

            for (const quality of [0.88, 0.8, 0.72, 0.64, 0.56]) {
                const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
                if (blob && blob.size <= MAX_UPLOAD_PHOTO_BYTES) {
                    const name = file.name.replace(/\.[^.]+$/, '') || 'report-photo';
                    return new File([blob], `${name}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified });
                }
            }
            scale *= 0.8;
        }
        throw new Error('Could not compress photograph below the upload limit');
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

const severityColor = (severity: PublicIssue['severity']) => ({
    low: '#2f8f5b',
    medium: '#eab308',
    high: '#f97316',
    critical: '#dc2626',
}[severity]);

function ReportPhoto({ photoUrl, token, reportId, loadingLabel }: { photoUrl: string; token: string; reportId: string; loadingLabel: string }) {
    const [source, setSource] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        let objectUrl = '';

        void fetch(photoUrl, {
            headers: { Authorization: `Bearer ${token}` },
            signal: controller.signal,
        })
            .then((response) => {
                if (!response.ok) throw new Error('Photograph could not be loaded');
                return response.blob();
            })
            .then((blob) => {
                objectUrl = URL.createObjectURL(blob);
                setSource(objectUrl);
            })
            .catch((error) => {
                if (error instanceof DOMException && error.name === 'AbortError') return;
                console.error(error);
            });

        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [photoUrl, token]);

    return source
        ? <Image className="report-photo" src={source} alt={`Pothole evidence for report ${reportId}`} width={88} height={68} unoptimized />
        : <div className="report-photo report-photo-loading" aria-label={loadingLabel}>{loadingLabel}</div>;
}

export default function Home() {
    const [currentPage, setCurrentPage] = useState<PageId>('home');
    const [submittedReportId, setSubmittedReportId] = useState('');
    const [focusedReportId, setFocusedReportId] = useState('');
    const [phone, setPhone] = useState('');
    const [phoneConsent, setPhoneConsent] = useState(false);
    const [profileName, setProfileName] = useState('');
    const [profileEmail, setProfileEmail] = useState('');
    const [authBusy, setAuthBusy] = useState(false);
    const [authToken, setAuthToken] = useState(() =>
        typeof window === 'undefined' ? '' : window.localStorage.getItem('token') || ''
    );
    const [userName, setUserName] = useState('Citizen');
    const [reports, setReports] = useState<CitizenReport[]>([]);
    const [reportsBusy, setReportsBusy] = useState(false);
    const [publicImpact, setPublicImpact] = useState<PublicImpact | null>(null);
    const [severity, setSeverity] = useState('Medium');
    const [description, setDescription] = useState('');
    const [latitude, setLatitude] = useState('');
    const [longitude, setLongitude] = useState('');
    const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
    const [photoCapturedAt, setPhotoCapturedAt] = useState('');
    const [locationCapturedAt, setLocationCapturedAt] = useState('');
    const [locationBusy, setLocationBusy] = useState(false);
    const [locationPermissionState, setLocationPermissionState] = useState<LocationPermissionState>('idle');
    const [photoFile, setPhotoFile] = useState<File | null>(null);
    const [photoConsent, setPhotoConsent] = useState(false);
    const [locationSource, setLocationSource] = useState<LocationSource | null>(null);
    const [photoExifBusy, setPhotoExifBusy] = useState(false);
    const [lastPhotoOrigin, setLastPhotoOrigin] = useState<PhotoPickOrigin | null>(null);
    const [reportBusy, setReportBusy] = useState(false);
    const [repairPhotoReportId, setRepairPhotoReportId] = useState('');
    const [repairPhotoFile, setRepairPhotoFile] = useState<File | null>(null);
    const [repairCopyEmail, setRepairCopyEmail] = useState('');
    const [repairBusy, setRepairBusy] = useState(false);
    const [legalType, setLegalType] = useState<LegalType | null>(null);
    const [toastMessage, setToastMessage] = useState('');
    const [toastVisible, setToastVisible] = useState(false);
    const [language, setLanguage] = useState<Language>(() => getStoredLanguage());
    const photoCameraInputRef = useRef<HTMLInputElement>(null);
    const photoUploadInputRef = useRef<HTMLInputElement>(null);
    const copy = t(language);

    const showToast = (message: string) => {
        setToastMessage(message);
        setToastVisible(true);
        window.setTimeout(() => setToastVisible(false), 2600);
    };

    const showPage = (page: PageId) => {
        setCurrentPage(page);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const clearAuthSession = () => {
        window.localStorage.removeItem('token');
        setAuthToken('');
        setReports([]);
        setUserName('Citizen');
    };

    const loadReports = async (token = authToken) => {
        if (!token) {
            return false;
        }

        setReportsBusy(true);
        try {
            const response = await fetch('/api/reports', {
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await response.json().catch(() => ({}));
            if (response.status === 401) {
                clearAuthSession();
                showToast(copy.toasts.signInRequired);
                return false;
            }
            if (!response.ok) {
                showToast(data.error || copy.toasts.loadReportsFailed);
                return false;
            }
            setReports(data.reports || []);
            setUserName(data.user?.name || 'Citizen');
            if (data.user?.email) setProfileEmail(data.user.email);
            return true;
        } catch (error) {
            console.error(error);
            showToast(copy.toasts.networkReports);
            return false;
        } finally {
            setReportsBusy(false);
        }
    };

    const openDashboard = (reportId = '') => {
        if (!authToken) {
            showPage('login');
            showToast(copy.toasts.signInRequired);
            return;
        }
        setFocusedReportId(reportId);
        showPage('dashboard');
        void loadReports();
    };

    const openReportEntry = () => {
        if (authToken) {
            showPage('report');
            return;
        }
        showPage('login');
    };

    const openPublicImpact = () => {
        showPage('impact');
        void loadPublicImpact();
    };

    const loadPublicImpact = async () => {
        try {
            const response = await fetch('/api/public-impact', { cache: 'no-store' });
            if (!response.ok) return;
            setPublicImpact(await response.json());
        } catch (error) {
            console.error(error);
        }
    };

    useEffect(() => {
        if (authToken) {
            void loadReports(authToken);
        }
    }, [authToken]);

    useEffect(() => {
        if (currentPage !== 'dashboard' || reportsBusy || !focusedReportId) return;
        if (!reports.some((report) => report.reportId === focusedReportId)) return;

        const reportElement = document.getElementById(`report-${focusedReportId}`);
        reportElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        reportElement?.focus({ preventScroll: true });
    }, [currentPage, focusedReportId, reports, reportsBusy]);

    useEffect(() => {
        if (authToken && currentPage === 'login') {
            showPage('dashboard');
        }
    }, [authToken, currentPage]);

    useEffect(() => {
        void loadPublicImpact();
    }, []);

    useEffect(() => {
        if (currentPage === 'home' || currentPage === 'impact') {
            void loadPublicImpact();
        }
    }, [currentPage]);

    useEffect(() => {
        document.documentElement.lang = language === 'kn' ? 'kn' : 'en';
    }, [language]);

    const toggleLanguage = () => {
        const next: Language = language === 'en' ? 'kn' : 'en';
        setLanguage(next);
        window.localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
        showToast(t(next).toasts[next === 'kn' ? 'languageSwitchedKn' : 'languageSwitchedEn']);
    };

    const handleLogin = async () => {
        if (!phoneConsent) {
            showToast(copy.toasts.acceptTerms);
            return;
        }
        if (phone.trim().length < 10) {
            showToast(copy.toasts.invalidPhone);
            return;
        }
        if (!profileName.trim()) {
            showToast(copy.toasts.enterName);
            return;
        }

        setAuthBusy(true);
        try {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    phone: phone.trim(),
                    name: profileName.trim(),
                    email: profileEmail.trim(),
                }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                showToast(data.error || copy.toasts.loginFailed);
                return;
            }

            window.localStorage.setItem('token', data.token);
            window.localStorage.setItem(
                `mirror_profile_${phone.trim()}`,
                JSON.stringify({ name: data.user?.name || profileName.trim(), email: data.user?.email || profileEmail.trim() || '' }),
            );
            setAuthToken(data.token);
            setUserName(data.user?.name || profileName.trim());
            await loadReports(data.token);
            showPage('dashboard');
            showToast(`${copy.toasts.welcome} ${data.user?.name || profileName.trim()}`);
        } catch (error) {
            console.error(error);
            showToast(copy.toasts.networkLogin);
        } finally {
            setAuthBusy(false);
        }
    };

    const stopGps = useRef<(() => void) | null>(null);
    useEffect(() => () => stopGps.current?.(), []);

    const captureLocation = () => {
        if (!window.isSecureContext) {
            setLocationPermissionState('unavailable');
            showToast(copy.toasts.httpsLocation);
            return;
        }
        if (!navigator.geolocation) {
            setLocationPermissionState('unavailable');
            showToast(copy.toasts.locationUnsupported);
            return;
        }

        setLocationBusy(true);
        setLocationPermissionState('requesting');
        stopGps.current?.();
        stopGps.current = captureReportGps(navigator.geolocation,
            (position) => {
                setLatitude(position.coords.latitude.toFixed(7));
                setLongitude(position.coords.longitude.toFixed(7));
                setLocationAccuracy(position.coords.accuracy);
                setLocationCapturedAt(new Date(position.timestamp).toISOString());
                setLocationSource('device');
                setLocationPermissionState('granted');
                setLocationBusy(false);
                if (position.coords.accuracy > 100) {
                    showToast(copy.toasts.gpsLow);
                } else {
                    showToast(copy.toasts.locationCaptured);
                }
            },
            (code) => {
                setLatitude('');
                setLongitude('');
                setLocationAccuracy(null);
                setLocationCapturedAt('');
                setLocationPermissionState(code === 1 ? 'denied' : 'idle');
                setLocationBusy(false);
                if (code === 1) {
                    showToast(copy.toasts.locationDenied);
                } else if (code === 2) {
                    showToast(copy.toasts.locationUnavailable);
                } else {
                    showToast(copy.toasts.locationTimeout);
                }
            },
        );
    };

    const resetPhotoInputs = () => {
        if (photoCameraInputRef.current) photoCameraInputRef.current.value = '';
        if (photoUploadInputRef.current) photoUploadInputRef.current.value = '';
    };

    const resetReportForm = () => {
        setPhotoFile(null);
        setLatitude('');
        setLongitude('');
        setLocationAccuracy(null);
        setPhotoCapturedAt('');
        setLocationCapturedAt('');
        setLocationPermissionState('idle');
        setLocationSource(null);
        setLastPhotoOrigin(null);
        setDescription('');
        setSeverity('Medium');
        setPhotoConsent(false);
        resetPhotoInputs();
    };

    const applyExifLocation = (exif: { latitude: number; longitude: number; capturedAt: string | null }) => {
        const capturedAt = exif.capturedAt || new Date().toISOString();
        setLatitude(exif.latitude.toFixed(7));
        setLongitude(exif.longitude.toFixed(7));
        setLocationAccuracy(PHOTO_EXIF_ASSUMED_ACCURACY_METERS);
        setPhotoCapturedAt(capturedAt);
        setLocationCapturedAt(capturedAt);
        setLocationSource('photo_exif');
        setLocationPermissionState('granted');
    };

    const handlePhotoSelected = async (file: File | null, origin: PhotoPickOrigin) => {
        setPhotoFile(null);
        setLatitude('');
        setLongitude('');
        setLocationAccuracy(null);
        setLocationCapturedAt('');
        setLocationSource(null);
        setLocationPermissionState('idle');

        if (!file) {
            setPhotoCapturedAt('');
            setLastPhotoOrigin(null);
            return;
        }

        if (file.size > MAX_REPORT_PHOTO_BYTES) {
            setPhotoFile(null);
            setPhotoCapturedAt('');
            setLastPhotoOrigin(null);
            resetPhotoInputs();
            showToast(copy.toasts.photoTooLarge);
            return;
        }

        setLastPhotoOrigin(origin);
        setPhotoExifBusy(true);
        try {
            const exif = await readPhotoExifLocation(file);
            const uploadFile = file.size > MAX_UPLOAD_PHOTO_BYTES
                ? await compressReportPhoto(file)
                : file;
            setPhotoFile(uploadFile);
            if (exif) {
                applyExifLocation(exif);
                showToast(copy.toasts.locationFromPhoto);
            } else if (origin === 'camera') {
                setPhotoCapturedAt(new Date().toISOString());
                showToast(copy.toasts.photoCaptured);
                captureLocation();
            } else {
                setPhotoCapturedAt(new Date(file.lastModified).toISOString());
                showToast(copy.toasts.uploadMissingGps);
            }
        } catch (error) {
            console.error(error);
            setPhotoFile(null);
            setLastPhotoOrigin(null);
            resetPhotoInputs();
            showToast(copy.toasts.photoCompressionFailed);
        } finally {
            setPhotoExifBusy(false);
            resetPhotoInputs();
        }
    };

    const submitReport = async () => {
        if (!authToken) {
            showPage('login');
            showToast(copy.toasts.signInSubmit);
            return;
        }
        if (!photoConsent) {
            showToast(copy.toasts.photoConsentRequired);
            return;
        }
        if (!photoFile) {
            showToast(copy.toasts.photoRequired);
            return;
        }
        if (missingPhotoGps || !latitude || !longitude) {
            showToast(copy.toasts.gpsNotCaptured);
            return;
        }
        if (locationAccuracy === null || locationAccuracy > 100) {
            showToast(copy.toasts.gpsAccuracyRequired);
            return;
        }

        const formData = new FormData();
        formData.append('photo', photoFile);
        formData.append('latitude', latitude);
        formData.append('longitude', longitude);
        formData.append('severity', severity);
        formData.append('description', description.trim());
        formData.append('photoCapturedAt', photoCapturedAt);
        formData.append('locationCapturedAt', locationCapturedAt);
        formData.append('locationAccuracy', String(locationAccuracy));
        formData.append('locationSource', locationSource || 'device');

        setReportBusy(true);
        try {
            const response = await fetch('/api/reports', {
                method: 'POST',
                headers: { Authorization: `Bearer ${authToken}` },
                body: formData,
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const serverError = typeof data.error === 'string'
                    ? data.error
                    : typeof data.message === 'string'
                        ? data.message
                        : '';
                showToast(serverError || formatMessage(copy.toasts.submitFailedStatus, { status: response.status }));
                return;
            }

            setSubmittedReportId(data.reportId);
            resetReportForm();
            await loadReports();
            void loadPublicImpact();
            showPage('success');
        } catch (error) {
            console.error(error);
            showToast(copy.toasts.networkSubmit);
        } finally {
            setReportBusy(false);
        }
    };

    const submitRepairPhoto = async (report: CitizenReport) => {
        if (!authToken || !repairPhotoFile || !repairCopyEmail.trim()) return;
        const formData = new FormData();
        formData.append('photo', repairPhotoFile);
        formData.append('copyEmail', repairCopyEmail.trim());
        setRepairBusy(true);
        try {
            const response = await fetch(`/api/reports/${encodeURIComponent(report.reportId)}/repair-update`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${authToken}` },
                body: formData,
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                showToast(data.error || copy.toasts.repairPhotoFailed);
                return;
            }
            setRepairPhotoReportId('');
            setRepairPhotoFile(null);
            await loadReports();
            showToast(data.emailStatus === 'sent'
                ? copy.toasts.repairPhotoEmailAccepted
                : data.emailStatus === 'failed'
                    ? copy.toasts.repairPhotoSavedEmailFailed
                    : copy.toasts.repairPhotoSavedEmailSkipped);
        } catch (error) {
            console.error(error);
            showToast(copy.toasts.networkSubmit);
        } finally {
            setRepairBusy(false);
        }
    };

    const severityOptions = ['low', 'medium', 'high', 'critical'] as const;
    const underVerificationCount = reports.filter((report) => ['reported', 'submitted', 'under_verification', 'verified', 'assigned'].includes(report.status)).length;
    const inProgressCount = reports.filter((report) => ['in_progress', 'repaired', 'reopened', 'escalated'].includes(report.status)).length;
    const closedCount = reports.filter((report) => report.status === 'closed').length;
    const latestReport = reports[0];
    const publicIssues = publicImpact?.issues || [];
    const publicMapMarkers = publicIssues.map((issue) => {
        const severityKey = issue.severity.toLowerCase() as PublicIssue['severity'];
        return {
            id: issue.id,
            latitude: issue.latitude,
            longitude: issue.longitude,
            color: severityColor(severityKey),
            label: `${translateSeverity(language, severityKey)} · ${translateStatus(language, issue.status)}`,
        };
    });
    const dashboardMapMarkers = reports.map((report) => ({
        id: report.reportId,
        latitude: report.latitude,
        longitude: report.longitude,
        color: severityColor(report.severity.toLowerCase() as PublicIssue['severity']),
        label: report.reportId,
    }));
    const reportPreviewMarkers = latitude && longitude
        ? [{
            id: 'preview',
            latitude: Number(latitude),
            longitude: Number(longitude),
            color: '#2878c8',
            label: copy.reportPreviewTitle,
        }]
        : [];

    const pageClass = (page: PageId) => `page${currentPage === page ? ' active' : ''}`;
    const missingPhotoGps = !!photoFile && lastPhotoOrigin === 'upload' && locationSource !== 'photo_exif';
    const needsGps = !missingPhotoGps && photoConsent && photoFile && !locationBusy && !photoExifBusy && !reportBusy
        && (!latitude || !longitude || locationAccuracy === null || locationAccuracy > 100);
    const reportSubmitDisabled = missingPhotoGps || reportBusy || locationBusy || photoExifBusy || !photoConsent || !photoFile || !latitude || !longitude || locationAccuracy === null || locationAccuracy > 100;
    const submitBlockedReason = reportBusy || locationBusy || photoExifBusy
        ? copy.submitBlockedBusy
        : !photoConsent
            ? copy.submitBlockedConsent
            : !photoFile
                ? copy.submitBlockedPhoto
                : missingPhotoGps
                    ? copy.uploadMissingGpsHint
                    : locationPermissionState === 'denied'
                    ? copy.locationBlocked
                    : !latitude || !longitude
                    ? copy.submitBlockedLocation
                    : locationAccuracy === null || locationAccuracy > 100
                        ? copy.submitBlockedAccuracy
                        : '';

    return (
        <div className="app">
            <header className="topbar">
                <button className="brand brand-button" type="button" onClick={() => showPage('home')}>
                    <span className="brand-mark">◒</span>
                    <span><strong>{copy.brandTitle}</strong><small>{copy.brandSubtitle}</small></span>
                </button>
                <nav className="nav" aria-label="Primary navigation">
                    <button type="button" onClick={() => showPage('home')}>{copy.navHome}</button>
                    <button type="button" onClick={() => openDashboard()}>{copy.navReports}</button>
                    <button type="button" onClick={openPublicImpact}>{copy.navImpact}</button>
                    <button className="lang" type="button" onClick={toggleLanguage}>{copy.langToggle}</button>
                </nav>
            </header>

            <main className="shell">
                <section className={pageClass('home')}>
                    <div className="hero">
                        <div className="hero-copy">
                            <div className="eyebrow">{copy.heroEyebrow}</div>
                            <h1>{copy.heroTitleLine1}<br />{copy.heroTitleLine2}<br /><span style={{ color: 'var(--green)' }}>{copy.heroTitleLine3}</span></h1>
                            <p>{copy.heroBody}</p>
                            <div className="actions">
                                <button className="primary" type="button" onClick={openReportEntry}>{copy.reportPothole}</button>
                                <button className="secondary" type="button" onClick={() => openDashboard()}>{copy.trackReport}</button>
                            </div>
                        </div>
                        <div className="hero-card">
                            <h3>{copy.liveMapTitle}</h3>
                            <ReportMap
                                markers={publicMapMarkers}
                                className="geo-map hero-map"
                                emptyLabel={publicImpact === null ? copy.mapLoading : copy.mapEmpty}
                                height={190}
                                zoom={12}
                            />
                            <div className="map-legend hero-map-legend" aria-label="Severity colour legend"><span><i className="legend-dot low" />{copy.severity.low}</span><span><i className="legend-dot medium" />{copy.severity.medium}</span><span><i className="legend-dot high" />{copy.severity.high}</span><span><i className="legend-dot critical" />{copy.severity.critical}</span></div>
                            {latestReport && <p className="hero-map-note">{copy.latestReport} <strong>{translateStatus(language, latestReport.status)}</strong></p>}
                        </div>
                    </div>
                    <div className="section">
                        <h2>{copy.howItWorks}</h2>
                        <p className="sub">{copy.howItWorksSub}</p>
                        <div className="steps">
                            {copy.steps.map((step, index) => (
                                <div className="step" key={step.title}><b>{index + 1}</b><h4>{step.title}</h4><p>{step.text}</p></div>
                            ))}
                        </div>
                    </div>
                    <div className="section">
                        <h2>{copy.impactSectionTitle}</h2>
                        <div className="impact">
                            <div className="card"><strong>{publicImpact?.totalReports ?? '—'}</strong><span>{copy.reportsReceived}</span></div>
                            <div className="card"><strong>{publicImpact?.underReview ?? '—'}</strong><span>{copy.underReview}</span></div>
                            <div className="card"><strong>{publicImpact?.inProgress ?? '—'}</strong><span>{copy.workInProgress}</span></div>
                            <div className="card"><strong>{publicImpact?.repaired ?? '—'}</strong><span>{copy.repaired}</span></div>
                        </div>
                    </div>
                </section>

                <section className={pageClass('login')}>
                    <div className="panel">
                        <div className="eyebrow">{copy.citizenAccess}</div>
                        <h2>{copy.signInTitle}</h2>
                        <p className="sub">{copy.signInSub}</p>
                        <div className="field">
                            <label htmlFor="phone">{copy.mobileNumber}</label>
                            <input id="phone" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder={copy.phonePlaceholder} inputMode="tel" />
                        </div>
                        <div className="field">
                            <label htmlFor="profileName">{copy.name} <span aria-hidden="true">*</span></label>
                            <input id="profileName" value={profileName} onChange={(event) => setProfileName(event.target.value)} placeholder={copy.namePlaceholder} maxLength={150} required />
                        </div>
                        <div className="field">
                            <label htmlFor="profileEmail">{copy.email} <span className="optional-label">{copy.optional}</span></label>
                            <input id="profileEmail" value={profileEmail} onChange={(event) => setProfileEmail(event.target.value)} placeholder={copy.emailPlaceholder} type="email" maxLength={254} />
                        </div>
                        <label className="consent">
                            <input type="checkbox" checked={phoneConsent} onChange={(event) => setPhoneConsent(event.target.checked)} />
                            <span>{copy.phoneConsentBefore} <button className="text-link" type="button" onClick={() => setLegalType('terms')}>{copy.termsOfUse}</button> {copy.phoneConsentBetween} <button className="text-link" type="button" onClick={() => setLegalType('privacy')}>{copy.privacyPolicy}</button>. {copy.phoneConsentAfter}</span>
                        </label>
                        <button className="primary full-width auth-action" type="button" disabled={!phoneConsent || authBusy || !phone.trim() || !profileName.trim()} onClick={handleLogin}>
                            {authBusy ? copy.pleaseWait : copy.acceptSendOtp}
                        </button>
                    </div>
                </section>

                <section className={pageClass('dashboard')}>
                    <div className="dash-head">
                        <div><div className="eyebrow">{copy.dashboardEyebrow}</div><h2>{copy.dashboardGreeting} {userName}</h2><p className="sub">{copy.dashboardSub}</p></div>
                        <button className="primary" type="button" onClick={() => showPage('report')}>{copy.newReportButton}</button>
                    </div>
                    <div className="stat-grid">
                        <div className="card"><strong>{reports.length}</strong><span>{copy.reportsSubmitted}</span></div>
                        <div className="card"><strong>{underVerificationCount}</strong><span>{copy.underVerification}</span></div>
                        <div className="card"><strong>{inProgressCount}</strong><span>{copy.inProgress}</span></div>
                        <div className="card"><strong>{closedCount}</strong><span>{copy.closed}</span></div>
                    </div>
                    <div className="section dashboard-reports">
                        <h2>{copy.recentReports}</h2>
                        {dashboardMapMarkers.length > 0 && (
                            <div className="card dashboard-map-card">
                                <h3>{copy.dashboardMapTitle}</h3>
                                <p className="sub">{copy.dashboardMapSub}</p>
                                <ReportMap markers={dashboardMapMarkers} className="geo-map dashboard-map" height={280} />
                            </div>
                        )}
                        <div className="reports">
                            {reportsBusy && <div className="card empty-reports">{copy.loadingReports}</div>}
                            {!reportsBusy && reports.length === 0 && <div className="card empty-reports">{copy.noReports}</div>}
                            {!reportsBusy && reports.map((report) => (
                                <div
                                    id={`report-${report.reportId}`}
                                    className={`report-row${focusedReportId === report.reportId ? ' report-row-focused' : ''}`}
                                    key={report.reportId}
                                    tabIndex={focusedReportId === report.reportId ? -1 : undefined}
                                    aria-label={focusedReportId === report.reportId ? copy.trackedReport : undefined}
                                >
                                    <div className="repair-evidence">
                                        <small>{copy.beforePhotoLabel}</small>
                                        {report.photoUrl
                                            ? <ReportPhoto photoUrl={report.photoUrl} token={authToken} reportId={report.reportId} loadingLabel={copy.loadingPhoto} />
                                            : <div className="report-photo report-photo-loading">{copy.noPhoto}</div>}
                                    </div>
                                    <div>
                                        <h4>{report.reportId}</h4>
                                        <p>{Number(report.latitude).toFixed(6)}, {Number(report.longitude).toFixed(6)} · {new Date(report.submittedAt).toLocaleDateString(language === 'kn' ? 'kn-IN' : 'en-IN')}</p>
                                        <a className="maps-link" href={googleMapsUrl(report.latitude, report.longitude)} target="_blank" rel="noopener noreferrer">{copy.openInMaps}</a>
                                        {report.afterPhotoUrl && (
                                            <div className="repair-evidence">
                                                <small>{copy.afterPhotoLabel}</small>
                                                <ReportPhoto photoUrl={report.afterPhotoUrl} token={authToken} reportId={report.reportId} loadingLabel={copy.loadingPhoto} />
                                            </div>
                                        )}
                                        {repairPhotoReportId === report.reportId ? (
                                            <div className="repair-update-form">
                                                <strong>{copy.repairPhotoTitle}</strong>
                                                <small className="muted-text">{copy.repairPhotoHint}</small>
                                                <label className="field-label" htmlFor={`repair-photo-${report.reportId}`}>{copy.afterPhotoLabel}</label>
                                                <input
                                                    id={`repair-photo-${report.reportId}`}
                                                    type="file"
                                                    accept="image/jpeg,image/png,image/webp"
                                                    capture="environment"
                                                    onChange={(event) => setRepairPhotoFile(event.target.files?.[0] || null)}
                                                />
                                                <label className="field-label" htmlFor={`repair-email-${report.reportId}`}>{copy.repairCopyEmail}</label>
                                                <input
                                                    id={`repair-email-${report.reportId}`}
                                                    type="email"
                                                    autoComplete="email"
                                                    value={repairCopyEmail}
                                                    onChange={(event) => setRepairCopyEmail(event.target.value)}
                                                    placeholder={copy.emailPlaceholder}
                                                    maxLength={254}
                                                />
                                                <div className="repair-update-actions">
                                                    <button type="button" className="primary" disabled={!repairPhotoFile || !repairCopyEmail.trim() || repairBusy} onClick={() => void submitRepairPhoto(report)}>
                                                        {repairBusy ? copy.repairPhotoSending : copy.repairPhotoSend}
                                                    </button>
                                                    <button type="button" className="secondary" disabled={repairBusy} onClick={() => { setRepairPhotoReportId(''); setRepairPhotoFile(null); }}>{copy.close}</button>
                                                </div>
                                            </div>
                                        ) : report.status !== 'closed' && (
                                            <button type="button" className="text-link repair-update-trigger" onClick={() => { setRepairPhotoReportId(report.reportId); setRepairPhotoFile(null); setRepairCopyEmail(profileEmail); }}>
                                                {copy.repairPhotoAction}
                                            </button>
                                        )}
                                    </div>
                                    <div className="report-row-status"><span className={`badge ${report.status === 'closed' ? 'green' : 'orange'}`}>{translateStatus(language, report.status)}</span><br /><small className="muted-text">{report.potholePublicId} · {translateSeverity(language, report.severity)}</small></div>
                                </div>
                            ))}
                        </div>
                    </div>
                </section>

                <section className={pageClass('report')}>
                    <div className="panel">
                        <div className="eyebrow">{copy.newReportEyebrow}</div><h2>{copy.newReportTitle}</h2><p className="sub">{copy.newReportSub}</p>
                        <div className="field">
                            <label>{copy.stepPhoto}</label>
                            <label className="consent"><input type="checkbox" checked={photoConsent} onChange={(event) => setPhotoConsent(event.target.checked)} /><span>{copy.photoConsentBefore} {copy.photoConsentAfter} <button className="text-link" type="button" onClick={() => setLegalType('privacy')}>{copy.learnMore}</button></span></label>
                            <input ref={photoCameraInputRef} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => void handlePhotoSelected(event.target.files?.[0] || null, 'camera')} />
                            <input ref={photoUploadInputRef} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => void handlePhotoSelected(event.target.files?.[0] || null, 'upload')} />
                            <div className="upload">
                                <button type="button" disabled={!photoConsent || locationBusy || photoExifBusy} onClick={() => photoCameraInputRef.current?.click()}>{copy.takePhoto}</button>
                                <button type="button" disabled={!photoConsent || locationBusy || photoExifBusy} onClick={() => photoUploadInputRef.current?.click()}>{copy.uploadPhoto}</button>
                            </div>
                            <small className="muted-text">{photoFile ? `${photoFile.name} · ${(photoFile.size / 1024 / 1024).toFixed(2)} MB` : copy.photoHint}</small>
                        </div>
                        <div className="field">
                            <label>{copy.stepLocation}</label>
                            {lastPhotoOrigin === 'camera' && locationSource !== 'photo_exif' && (
                                <button className="secondary full-width" type="button" disabled={!photoConsent || !photoFile || locationBusy || photoExifBusy} onClick={captureLocation}>
                                    {locationBusy ? copy.capturingLocation : locationPermissionState === 'granted' && locationSource === 'device' ? copy.captureLocationAgain : copy.captureLocation}
                                </button>
                            )}
                            <div className="location-lock card">
                                {photoExifBusy
                                    ? copy.readingPhotoLocation
                                    : locationBusy
                                    ? copy.waitingGps
                                    : locationPermissionState === 'unavailable'
                                        ? copy.httpsRequired
                                        : locationPermissionState === 'denied'
                                            ? copy.locationBlocked
                                            : latitude && longitude
                                                ? locationSource === 'photo_exif'
                                                    ? <><strong>{copy.locationFromPhotoExif}</strong><span>{latitude}, {longitude}</span><small>{copy.exifAccuracyNote}</small></>
                                                    : <><strong>{(locationAccuracy || 0) <= 100 ? copy.locationVerified : copy.locationTooLow}</strong><span>{latitude}, {longitude}</span><small>{formatMessage(copy.accuracyRequired, { accuracy: Math.round(locationAccuracy || 0) })}</small></>
                                                : photoFile
                                                    ? lastPhotoOrigin === 'upload'
                                                        ? copy.uploadMissingGpsHint
                                                        : copy.photoReadyCapture
                                                    : copy.takePhotoFirst}
                            </div>
                            {currentPage === 'report' && photoConsent && locationSource === 'photo_exif' && latitude && longitude && (
                                <PhotoDistance key={latitude + ',' + longitude} latitude={Number(latitude)} longitude={Number(longitude)} language={language} />
                            )}
                            {reportPreviewMarkers.length > 0 && (
                                <div className="report-preview-map">
                                    <strong>{copy.reportPreviewTitle}</strong>
                                    <p className="sub">{copy.reportPreviewSub}</p>
                                    <ReportMap markers={reportPreviewMarkers} className="geo-map report-map" height={240} zoom={18} />
                                    <a className="maps-link" href={googleMapsUrl(Number(latitude), Number(longitude))} target="_blank" rel="noopener noreferrer">{copy.openInMaps}</a>
                                </div>
                            )}
                        </div>
                        <div className="field">
                            <label>{copy.stepSeverity}</label>
                            <div className="severity">{severityOptions.map((value) => {
                                const apiValue = `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
                                return <button className={severity === apiValue ? 'selected' : ''} type="button" key={value} onClick={() => setSeverity(apiValue)}>{copy.severity[value]}</button>;
                            })}</div>
                        </div>
                        <div className="field"><label htmlFor="description">{copy.stepDescription}</label><textarea id="description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} placeholder={copy.descriptionPlaceholder} /></div>
                        <button className="primary full-width report-submit" type="button" disabled={reportSubmitDisabled} onClick={submitReport}>{reportBusy ? copy.submittingReport : copy.reviewSubmit}</button>
                        {reportSubmitDisabled && submitBlockedReason && <p className="submit-blocked-note" role="status">{submitBlockedReason}</p>}
                        {needsGps && (
                            <button type="button" className="secondary full-width" onClick={captureLocation}>
                                {copy.captureAtPothole}
                            </button>
                        )}
                    </div>
                </section>

                <section className={pageClass('success')}>
                    <div className="panel success-panel" aria-labelledby="report-success-title">
                        <div className="success-icon" aria-hidden="true">✓</div>
                        <div className="eyebrow">{copy.reportReceived}</div>
                        <h2 id="report-success-title">{copy.reportSubmittedSuccessfully}</h2>
                        <p className="sub">{copy.reportRecordedAndTracked}</p>
                        <div className="card report-id-card">
                            <span className="report-id-label">{copy.yourReportId}</span>
                            <strong className="report-id">{submittedReportId}</strong>
                        </div>
                        <div className="actions centered-actions">
                            <button className="primary" type="button" onClick={() => openDashboard(submittedReportId)}>{copy.trackSubmittedReport}</button>
                            <button className="secondary" type="button" onClick={() => { resetReportForm(); openReportEntry(); }}>{copy.reportAnotherPothole}</button>
                            <button className="secondary" type="button" onClick={() => showPage('home')}>{copy.backHome}</button>
                        </div>
                    </div>
                </section>

                <section className={pageClass('impact')}>
                    <div className="eyebrow">{copy.impactEyebrow}</div><h2>{copy.impactTitle}</h2><p className="sub">{copy.impactSub}</p>
                    <div className="impact impact-top">
                        <div className="card"><strong>{publicImpact?.totalReports ?? '—'}</strong><span>{copy.reportsReceived}</span></div>
                        <div className="card"><strong>{publicImpact?.underReview ?? '—'}</strong><span>{copy.underReview}</span></div>
                        <div className="card"><strong>{publicImpact?.inProgress ?? '—'}</strong><span>{copy.workInProgress}</span></div>
                        <div className="card"><strong>{publicImpact?.repaired ?? '—'}</strong><span>{copy.repaired}</span></div>
                    </div>
                    <div className="card public-map-card">
                        <div className="map-heading"><div><h3>{copy.mapHeadingTitle}</h3><p>{copy.mapHeadingSub}</p></div><span>{formatMessage(copy.visibleCount, { count: publicIssues.length })}</span></div>
                        <ReportMap
                            markers={publicMapMarkers}
                            className="geo-map public-map"
                            emptyLabel={copy.publicMapEmpty}
                            height={370}
                            zoom={13}
                        />
                        <div className="map-legend" aria-label="Severity colour legend"><span><i className="legend-dot low" />{copy.severity.low}</span><span><i className="legend-dot medium" />{copy.severity.medium}</span><span><i className="legend-dot high" />{copy.severity.high}</span><span><i className="legend-dot critical" />{copy.severity.critical}</span></div>
                    </div>
                    <div className="section public-issue-list">
                        <h3>{copy.issueListTitle}</h3>
                        <p className="sub">{copy.issueListSub}</p>
                        <div className="issue-list">
                            {publicIssues.length === 0 && <div className="card issue-row empty-issue-list">{copy.publicMapEmpty}</div>}
                            {publicIssues.map((issue) => (
                                <div className="card issue-row" key={issue.id}>
                                    <div className="issue-row-main">
                                        <strong>{issue.id}</strong>
                                        <span className={`badge ${issue.status === 'closed' ? 'green' : 'orange'}`}>{translateStatus(language, issue.status)}</span>
                                    </div>
                                    <p>{translateSeverity(language, issue.severity)} · {copy.exactLocation}: {issue.latitude.toFixed(6)}, {issue.longitude.toFixed(6)} · <a className="maps-link" href={googleMapsUrl(issue.latitude, issue.longitude)} target="_blank" rel="noopener noreferrer">{copy.openInMaps}</a></p>
                                </div>
                            ))}
                        </div>
                    </div>
                </section>

                <footer className="footer"><span>{copy.footer}</span><span><button className="footer-link" type="button" onClick={() => setLegalType('privacy')}>{copy.privacy}</button> · <button className="footer-link" type="button" onClick={() => setLegalType('terms')}>{copy.terms}</button> · {copy.accessibility}</span></footer>
            </main>

            {toastVisible && <div className="toast visible-toast" role="status">{toastMessage}</div>}
            {legalType && (
                <div className="legal-overlay" role="presentation" onClick={() => setLegalType(null)}>
                    <div className="panel legal-panel" role="dialog" aria-modal="true" aria-labelledby="legal-title" onClick={(event) => event.stopPropagation()}>
                        <button className="legal-close" type="button" aria-label={copy.close} onClick={() => setLegalType(null)}>×</button>
                        <div className="eyebrow">{legalType === 'terms' ? copy.legalTermsEyebrow : copy.legalPrivacyEyebrow}</div><h2 id="legal-title">{legalType === 'terms' ? copy.legalTermsEyebrow : copy.legalPrivacyEyebrow}</h2>
                        {legalType === 'terms' ? <><p>{copy.legalTermsBody1}</p><p>{copy.legalTermsBody2}</p></> : <><p>{copy.legalPrivacyBody1}</p><p>{copy.legalPrivacyBody2}</p><p>{copy.legalPrivacyBody3}</p></>}
                        <button className="primary full-width legal-accept" type="button" onClick={() => setLegalType(null)}>{copy.understand}</button>
                    </div>
                </div>
            )}
        </div>
    );
}
