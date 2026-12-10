/**
 * RoomAssignmentModal (Oda Blokaj / Seçim Ekranı)
 *
 * İş Kuralları (Business Logic):
 * 1. Varsayılan olarak SADECE misafirin satın aldığı oda tipindeki (bookedRoomTypeCode) müsait odaları yükler.
 * 2. Housekeeping statüsüne (VC, VD, OC, OD) göre filtreleme imkanı sunar. Arızalı (OOO) odalar backend tarafından
 *    zaten filtrelendiği (exclude) için bu ekrana hiç yansımaz ve seçilemez.
 * 3. Resepsiyonist isterse filtre barından diğer oda tiplerini (Upgrade/Downgrade) veya "Tümü"nü seçebilir.
 * 4. Odaları Kat (Floor) bazında gruplayarak sunar.
 * 5. IN_HOUSE (Konaklayan) misafirlerde blokaj kaldırma (Unassign) işlemini kilitler.
 */

import { useState, useEffect, useMemo } from 'react';
import { useAvailableRooms, useRoomTypes } from '../../hooks/useHotelData';
import { X, DoorOpen, DoorClosed, AlertTriangle, Loader2, Ban, Layers, Check, Sparkles } from 'lucide-react';

// HK Statüleri için etiket ve ton sözlüğü (DRY). Tailwind sınıfları tam adlarıyla yazıldı.
const HK_STATUS = {
    VC: { label: 'Boş Temiz (VC)', tone: 'ok' },
    VD: { label: 'Boş Kirli (VD)', tone: 'warn' },
    OC: { label: 'Dolu Temiz (OC)', tone: 'ok' },
    OD: { label: 'Dolu Kirli (OD)', tone: 'warn' },
};

const TONE_BADGE = {
    ok: 'bg-ok-bg text-ok-fg border-ok-line',
    warn: 'bg-warn-bg text-warn-fg border-warn-line',
    bad: 'bg-bad-bg text-bad-fg border-bad-line',
    quiet: 'bg-quiet-bg text-quiet-fg border-quiet-line',
};

const TONE_DOT = {
    ok: 'bg-ok-dot',
    warn: 'bg-warn-dot',
    bad: 'bg-bad-dot',
    quiet: 'bg-quiet-dot',
};

// Filtre çipleri için ortak sınıflar
const CHIP_BASE = 'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition duration-150 motion-reduce:transition-none cursor-pointer';
const CHIP_IDLE = 'border border-line-strong bg-surface text-ink-soft hover:bg-sunken';
const CHIP_ACTIVE = 'bg-ink text-paper-50';

const RoomAssignmentModal = ({
    isOpen,
    onClose,
    onAssign,
    checkIn,
    checkOut,
    currentRoomId,
    reservationStatus,
    bookedRoomTypeCode
}) => {
    // ==========================================
    // 1. YEREL DURUM (LOCAL STATE) & VERİ ÇEKİMİ
    // ==========================================
    const [selectedRoomId, setSelectedRoomId] = useState(currentRoomId || null);

    // Filtre 1: Oda Tipi (Varsayılan: Misafirin satın aldığı tip, yoksa 'ALL')
    const [activeTypeFilter, setActiveTypeFilter] = useState(bookedRoomTypeCode || 'ALL');

    // Filtre 2: Housekeeping Statüsü (Varsayılan: Tümü)
    const [activeHKFilter, setActiveHKFilter] = useState('ALL');

    const { data: availableRooms, isLoading, isError } = useAvailableRooms(checkIn, checkOut);
    const { data: roomTypes } = useRoomTypes();

    useEffect(() => {
        if (isOpen) {
            setSelectedRoomId(currentRoomId || null);
            setActiveTypeFilter(bookedRoomTypeCode || 'ALL');
            setActiveHKFilter('ALL');
        }
    }, [isOpen, currentRoomId, bookedRoomTypeCode]);

    // ==========================================
    // 2. VERİ NORMALİZASYONU VE TÜRETİLMİŞ DURUMLAR
    // ==========================================
    const isUnassignLocked = reservationStatus === 'IN_HOUSE';

    const roomTypeMap = useMemo(() => {
        const map = {};
        if (Array.isArray(roomTypes)) {
            roomTypes.forEach(rt => {
                map[rt.id] = rt;
                map[rt.code] = rt;
            });
        }
        return map;
    }, [roomTypes]);

    const resolveRoomTypeCode = (room) => {
        if (room.room_type_code) return room.room_type_code;
        if (typeof room.room_type === 'object' && room.room_type?.code) return room.room_type.code;
        const typeId = room.room_type_id || room.room_type;
        return roomTypeMap[typeId]?.code || 'STD';
    };

    // Oda Tipi Filtresi için Sayaçlar (Sadece statü filtresinden geçenleri sayar)
    const typeCounts = useMemo(() => {
        const counts = { ALL: 0 };
        if (!Array.isArray(availableRooms)) return counts;

        availableRooms.forEach(room => {
            // Eğer bir HK statüsü seçiliyse ve bu oda o statüde değilse sayma
            if (activeHKFilter !== 'ALL' && room.status !== activeHKFilter) return;

            const code = resolveRoomTypeCode(room);
            counts.ALL += 1;
            counts[code] = (counts[code] || 0) + 1;
        });
        return counts;
    }, [availableRooms, activeHKFilter, roomTypeMap]);

    // HK Statüsü Filtresi için Sayaçlar (Sadece oda tipi filtresinden geçenleri sayar)
    const hkCounts = useMemo(() => {
        const counts = { ALL: 0, VC: 0, VD: 0, OC: 0, OD: 0 };
        if (!Array.isArray(availableRooms)) return counts;

        availableRooms.forEach(room => {
            // Eğer bir oda tipi seçiliyse ve bu oda o tipte değilse sayma
            if (activeTypeFilter !== 'ALL' && resolveRoomTypeCode(room) !== activeTypeFilter) return;

            counts.ALL += 1;
            if (room.status && counts[room.status] !== undefined) {
                counts[room.status] += 1;
            }
        });
        return counts;
    }, [availableRooms, activeTypeFilter, roomTypeMap]);


    const typeFilterOptions = useMemo(() => {
        const options = [];
        if (Array.isArray(roomTypes) && roomTypes.length > 0) {
            roomTypes.forEach(rt => {
                options.push({
                    code: rt.code,
                    name: rt.name,
                    count: typeCounts[rt.code] || 0,
                    isBookedType: rt.code === bookedRoomTypeCode
                });
            });
        } else {
            Object.keys(typeCounts).filter(k => k !== 'ALL').forEach(code => {
                options.push({
                    code,
                    name: code,
                    count: typeCounts[code] || 0,
                    isBookedType: code === bookedRoomTypeCode
                });
            });
        }
        return options;
    }, [roomTypes, typeCounts, bookedRoomTypeCode]);

    // ÇİFT FİLTRELEME: Önce Tipe, sonra Statüye göre süz ve Katlara göre grupla
    const groupedRooms = useMemo(() => {
        if (!Array.isArray(availableRooms)) return {};

        const filtered = availableRooms.filter(room => {
            const matchType = activeTypeFilter === 'ALL' || resolveRoomTypeCode(room) === activeTypeFilter;
            const matchHK = activeHKFilter === 'ALL' || room.status === activeHKFilter;
            return matchType && matchHK;
        });

        return filtered.reduce((acc, room) => {
            const floor = room.floor != null ? String(room.floor) : 'Diğer';
            if (!acc[floor]) acc[floor] = [];
            acc[floor].push(room);
            return acc;
        }, {});
    }, [availableRooms, activeTypeFilter, activeHKFilter, roomTypeMap]);

    // ==========================================
    // 3. ERKEN DÖNÜŞ (EARLY RETURN)
    // ==========================================
    if (!isOpen) return null;

    // ==========================================
    // 4. AKSİYON İŞLEYİCİLER
    // ==========================================
    const handleRoomSelect = (roomId) => {
        setSelectedRoomId(roomId);
    };

    const handleUnassign = () => {
        if (isUnassignLocked) return;
        setSelectedRoomId(null);
    };

    const selectedRoomDetails = availableRooms?.find(r => String(r.id) === String(selectedRoomId));
    const selectedRoomTypeCode = selectedRoomDetails ? resolveRoomTypeCode(selectedRoomDetails) : null;
    const isDifferentRoomType = selectedRoomDetails && bookedRoomTypeCode && selectedRoomTypeCode !== bookedRoomTypeCode;

    const handleConfirm = () => {
        onAssign(selectedRoomId, selectedRoomDetails?.room_number || null);
        onClose();
    };

    const visibleRoomCount = Object.values(groupedRooms).reduce((sum, arr) => sum + arr.length, 0);

    // ==========================================
    // 5. EKRAN ÇİZİMİ (RENDER)
    // ==========================================
    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* 5.1 HEADER */}
                <div className="flex shrink-0 items-start justify-between gap-4 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
                            <DoorOpen size={18} strokeWidth={1.75} className="text-ink-muted" />
                            Oda Seçimi ve Blokaj Yönetimi
                        </h2>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium tabular-nums text-ink-soft">
                                {checkIn?.split('-').reverse().join('.')} — {checkOut?.split('-').reverse().join('.')}
                            </span>
                            {bookedRoomTypeCode && (
                                <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-soft">
                                    Satın Alınan: {bookedRoomTypeCode}
                                </span>
                            )}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        title="Kapat"
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted transition duration-150 motion-reduce:transition-none hover:bg-sunken hover:text-ink cursor-pointer"
                    >
                        <X size={18} strokeWidth={1.75} />
                    </button>
                </div>

                {/* 5.2 ÜST KONTROL BAR: BLOKAJSIZ BEKLET & FİLTRELER */}
                <div className="flex shrink-0 flex-col gap-4 border-b border-line bg-canvas px-6 py-5">

                    {/* Üst Satır: Blokajı Kaldır & Temizlik Filtresi */}
                    <div className="flex flex-wrap items-center justify-between gap-4">

                        {/* Sol: HK Filtreleri */}
                        <div className="flex flex-col gap-1.5">
                            <span className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                <Sparkles size={12} strokeWidth={1.75} /> Temizlik / Statü
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setActiveHKFilter('ALL')}
                                    className={`${CHIP_BASE} ${activeHKFilter === 'ALL' ? CHIP_ACTIVE : CHIP_IDLE}`}
                                >
                                    Tümü <span className="tabular-nums opacity-70">({hkCounts.ALL})</span>
                                </button>

                                {Object.entries(HK_STATUS).map(([key, data]) => {
                                    const isActive = activeHKFilter === key;
                                    const count = hkCounts[key] || 0;

                                    return (
                                        <button
                                            key={key}
                                            type="button"
                                            onClick={() => setActiveHKFilter(key)}
                                            className={`${CHIP_BASE} ${isActive ? CHIP_ACTIVE : CHIP_IDLE} ${count === 0 && !isActive ? 'opacity-50' : ''}`}
                                        >
                                            <span className={`size-1.5 rounded-full ${TONE_DOT[data.tone]}`} aria-hidden="true" />
                                            {data.label} <span className="tabular-nums opacity-70">({count})</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Sağ: Blokajsız (Havuz) Butonu */}
                        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3 shadow-card">
                            <div className="text-right">
                                <h3 className="text-sm font-medium text-ink">Havuzda Beklet</h3>
                                <p className="text-xs text-ink-muted">
                                    Fiziksel blokaj atamadan kapasite sat.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={handleUnassign}
                                disabled={isUnassignLocked || selectedRoomId === null}
                                title={isUnassignLocked ? "İçeride konaklayan misafirin oda blokajı kaldırılamaz." : ""}
                                className={`${CHIP_BASE} h-9 px-3.5 ${
                                    selectedRoomId === null
                                        ? 'bg-ink text-paper-50'
                                        : isUnassignLocked
                                            ? 'cursor-not-allowed bg-paper-200 text-paper-500'
                                            : CHIP_IDLE
                                }`}
                            >
                                <Ban size={14} strokeWidth={1.75} />
                                {selectedRoomId === null ? 'Blokajsız' : 'Blokajı Kaldır'}
                            </button>
                        </div>

                    </div>

                    {/* Alt Satır: Oda Tipi Filtreleri */}
                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
                        <span className="mr-2 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                            <Layers size={12} strokeWidth={1.75} /> Oda Tipi
                        </span>

                        {typeFilterOptions.map((opt) => {
                            const isActive = activeTypeFilter === opt.code;
                            return (
                                <button
                                    key={opt.code}
                                    type="button"
                                    onClick={() => setActiveTypeFilter(opt.code)}
                                    className={`${CHIP_BASE} ${isActive ? CHIP_ACTIVE : CHIP_IDLE}`}
                                >
                                    <span>{opt.name} ({opt.code})</span>
                                    {opt.isBookedType && (
                                        <span className={`rounded px-1.5 py-px text-[10px] font-medium ${
                                            isActive ? 'bg-paper-50/20 text-paper-50' : 'border border-info-line bg-info-bg text-info-fg'
                                        }`}>
                                            Satın Alınan
                                        </span>
                                    )}
                                    <span className={`rounded-full px-1.5 text-[11px] font-medium tabular-nums ${
                                        isActive ? 'bg-paper-50/20 text-paper-50' : 'bg-sunken text-ink-muted'
                                    }`}>
                                        {opt.count}
                                    </span>
                                </button>
                            );
                        })}

                        <button
                            type="button"
                            onClick={() => setActiveTypeFilter('ALL')}
                            className={`${CHIP_BASE} ${activeTypeFilter === 'ALL' ? CHIP_ACTIVE : CHIP_IDLE}`}
                        >
                            <span>Tüm Oda Tipleri</span>
                            <span className={`rounded-full px-1.5 text-[11px] font-medium tabular-nums ${
                                activeTypeFilter === 'ALL' ? 'bg-paper-50/20 text-paper-50' : 'bg-sunken text-ink-muted'
                            }`}>
                                {typeCounts.ALL || 0}
                            </span>
                        </button>
                    </div>
                </div>

                {/* 5.3 ODA LİSTESİ (KATLARA GÖRE GRUPLU) */}
                <div className="custom-scrollbar flex-1 overflow-y-auto bg-canvas px-6 py-6">
                    {isLoading ? (
                        <div className="flex h-48 flex-col items-center justify-center text-ink-muted">
                            <Loader2 size={24} strokeWidth={1.75} className="mb-3 animate-spin motion-reduce:animate-none text-ink-faint" />
                            <p className="text-sm">Müsait odalar aranıyor...</p>
                        </div>
                    ) : isError ? (
                        <div className="flex h-48 flex-col items-center justify-center text-bad-fg">
                            <AlertTriangle size={24} strokeWidth={1.75} className="mb-3" />
                            <p className="text-sm">Odalar yüklenirken bir hata oluştu.</p>
                        </div>
                    ) : visibleRoomCount === 0 ? (
                        <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-line bg-surface p-6 text-ink-muted">
                            <DoorClosed size={40} strokeWidth={1.5} className="mb-3 text-ink-faint" />
                            {activeTypeFilter !== 'ALL' || activeHKFilter !== 'ALL' ? (
                                <>
                                    <p className="text-sm font-medium text-ink-soft">
                                        Seçili filtrelere uygun müsait oda bulunamadı.
                                    </p>
                                    <p className="mb-4 mt-1 text-xs text-ink-muted">
                                        Filtreleri sıfırlayarak diğer odaları görüntüleyebilirsiniz.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => { setActiveTypeFilter('ALL'); setActiveHKFilter('ALL'); }}
                                        className="inline-flex h-9 items-center justify-center rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                                    >
                                        Filtreleri Temizle
                                    </button>
                                </>
                            ) : (
                                <p className="text-sm">Bu tarihlerde otelde hiç müsait oda bulunamadı.</p>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-6">
                            {Object.keys(groupedRooms).sort((a, b) => {
                                if (a === 'Diğer') return 1;
                                if (b === 'Diğer') return -1;
                                return parseInt(a) - parseInt(b);
                            }).map((floor) => (
                                <div key={floor} className="rounded-xl border border-line bg-surface p-5 shadow-card">
                                    <h3 className="mb-4 flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                        {floor === 'Diğer' ? floor : `${floor}. Kat`}
                                        <span className="h-px flex-1 bg-line" aria-hidden="true" />
                                    </h3>
                                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                                        {groupedRooms[floor].map((room) => {
                                            const isSelected = selectedRoomId !== null && String(selectedRoomId) === String(room.id);
                                            const currentRoomTypeCode = resolveRoomTypeCode(room);
                                            const isMismatch = bookedRoomTypeCode && currentRoomTypeCode !== bookedRoomTypeCode;

                                            // Doluluk ve temizlik ayrı kanal: OC/OD için solda mürekkep şeridi, temizlik için nokta + metin
                                            const hkTone = room.status === 'VC' || room.status === 'OC' ? 'ok' : room.status === 'VD' || room.status === 'OD' ? 'warn' : 'quiet';
                                            const isOccupied = room.status === 'OC' || room.status === 'OD';
                                            const hkLabel = room.status || 'Bilinmiyor';

                                            return (
                                                <button
                                                    key={room.id}
                                                    type="button"
                                                    onClick={() => handleRoomSelect(room.id)}
                                                    className={`relative flex min-h-[92px] flex-col overflow-hidden rounded-xl border p-3 pt-4 text-left transition duration-150 motion-reduce:transition-none cursor-pointer ${
                                                        isSelected
                                                            ? 'border-ink bg-surface ring-1 ring-ink'
                                                            : isOccupied
                                                                ? 'border-line bg-sunken hover:border-line-strong'
                                                                : 'border-line bg-surface hover:border-line-strong'
                                                    }`}
                                                >
                                                    {/* Dolu odalar: solda 3 px mürekkep şeridi */}
                                                    {isOccupied && (
                                                        <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                                                    )}

                                                    {/* Seçili işareti */}
                                                    {isSelected && (
                                                        <span className="absolute right-2 top-2 flex size-5 items-center justify-center rounded-full bg-ink text-paper-50">
                                                            <Check size={12} strokeWidth={2.25} />
                                                        </span>
                                                    )}

                                                    {/* Upgrade/Downgrade uyarısı: metinle birlikte */}
                                                    {isMismatch && (
                                                        <span
                                                            className="absolute -left-px -top-px z-10 inline-flex items-center gap-1 rounded-br-md border border-warn-line bg-warn-bg px-1.5 py-0.5 text-[10px] font-medium text-warn-fg"
                                                            title={`Farklı Oda Tipi: Satın alınan (${bookedRoomTypeCode}), bu oda (${currentRoomTypeCode})`}
                                                        >
                                                            <AlertTriangle size={10} strokeWidth={2} /> Farklı Tip
                                                        </span>
                                                    )}

                                                    {/* Temizlik rozeti: nokta + metin */}
                                                    <span className={`mb-1 inline-flex w-fit items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs font-medium ${TONE_BADGE[hkTone]}`}>
                                                        <span className={`size-1.5 rounded-full ${TONE_DOT[hkTone]}`} aria-hidden="true" />
                                                        {hkLabel}
                                                    </span>

                                                    <span className="mt-auto text-lg font-semibold tabular-nums tracking-tight text-ink">
                                                        {room.room_number}
                                                    </span>
                                                    <span className={`font-mono text-xs ${
                                                        isMismatch ? 'text-warn-fg' : 'text-ink-muted'
                                                    }`}>
                                                        {currentRoomTypeCode}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* 5.4 FOOTER (ONAY ALANI) */}
                <div className="flex shrink-0 items-center justify-between gap-4 rounded-b-2xl border-t border-line bg-canvas px-6 py-4">
                    <div className="min-w-0 flex-1">
                        {isDifferentRoomType ? (
                            <p className="flex items-center gap-1.5 text-xs font-medium text-warn-fg">
                                <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
                                Seçilen oda ({selectedRoomTypeCode}), misafirin satın aldığı ({bookedRoomTypeCode}) tipinden farklı! (Upgrade / Downgrade)
                            </p>
                        ) : isUnassignLocked && selectedRoomId === currentRoomId ? (
                            <p className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
                                <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-warn-dot" />
                                Misafir içeride konaklıyor. Sadece başka bir boş oda seçerek taşıma (Room Move) yapabilirsiniz.
                            </p>
                        ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer"
                        >
                            İptal
                        </button>
                        <button
                            type="button"
                            onClick={handleConfirm}
                            disabled={isLoading || isError || (!selectedRoomId && !isUnassignLocked && currentRoomId === null)}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer"
                        >
                            Seçimi Onayla
                        </button>
                    </div>
                </div>

            </div>
        </div>
    );
};

export default RoomAssignmentModal;
