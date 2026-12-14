/**
 * RoomAssignmentModal (Room Block / Selection Screen)
 *
 * Business Logic:
 * 1. By default, it loads ONLY the available rooms of the room type the guest purchased (bookedRoomTypeCode).
 * 2. It offers filtering by housekeeping status (VC, VD, OC, OD). Out-of-order (OOO) rooms are already
 *    filtered out (excluded) by the backend, so they never appear on this screen and cannot be selected.
 * 3. The receptionist can choose other room types (Upgrade/Downgrade) or "All" from the filter bar.
 * 4. Rooms are presented grouped by floor.
 * 5. For IN_HOUSE guests, removing the block (Unassign) is locked.
 */

import { useState, useEffect, useMemo } from 'react';
import { useAvailableRooms, useRoomTypes } from '../../hooks/useHotelData';
import { X, DoorOpen, DoorClosed, AlertTriangle, Loader2, Ban, Layers, Check, Sparkles } from 'lucide-react';

// Label and tone dictionary for HK statuses (DRY). Tailwind classes are written out in full.
const HK_STATUS = {
    VC: { label: 'Vacant Clean (VC)', tone: 'ok' },
    VD: { label: 'Vacant Dirty (VD)', tone: 'warn' },
    OC: { label: 'Occupied Clean (OC)', tone: 'ok' },
    OD: { label: 'Occupied Dirty (OD)', tone: 'warn' },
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

// Shared classes for filter chips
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
    // 1. LOCAL STATE & DATA FETCHING
    // ==========================================
    const [selectedRoomId, setSelectedRoomId] = useState(currentRoomId || null);

    // Filter 1: Room type (default: the type the guest purchased, otherwise 'ALL')
    const [activeTypeFilter, setActiveTypeFilter] = useState(bookedRoomTypeCode || 'ALL');

    // Filter 2: Housekeeping status (default: All)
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
    // 2. DATA NORMALIZATION AND DERIVED STATE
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

    // Counters for the room type filter (count only rooms that pass the status filter)
    const typeCounts = useMemo(() => {
        const counts = { ALL: 0 };
        if (!Array.isArray(availableRooms)) return counts;

        availableRooms.forEach(room => {
            // If an HK status is selected and this room is not in that status, do not count it
            if (activeHKFilter !== 'ALL' && room.status !== activeHKFilter) return;

            const code = resolveRoomTypeCode(room);
            counts.ALL += 1;
            counts[code] = (counts[code] || 0) + 1;
        });
        return counts;
    }, [availableRooms, activeHKFilter, roomTypeMap]);

    // Counters for the HK status filter (count only rooms that pass the room type filter)
    const hkCounts = useMemo(() => {
        const counts = { ALL: 0, VC: 0, VD: 0, OC: 0, OD: 0 };
        if (!Array.isArray(availableRooms)) return counts;

        availableRooms.forEach(room => {
            // If a room type is selected and this room is not of that type, do not count it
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

    // DOUBLE FILTERING: first by type, then by status, and group by floor
    const groupedRooms = useMemo(() => {
        if (!Array.isArray(availableRooms)) return {};

        const filtered = availableRooms.filter(room => {
            const matchType = activeTypeFilter === 'ALL' || resolveRoomTypeCode(room) === activeTypeFilter;
            const matchHK = activeHKFilter === 'ALL' || room.status === activeHKFilter;
            return matchType && matchHK;
        });

        return filtered.reduce((acc, room) => {
            const floor = room.floor != null ? String(room.floor) : 'Other';
            if (!acc[floor]) acc[floor] = [];
            acc[floor].push(room);
            return acc;
        }, {});
    }, [availableRooms, activeTypeFilter, activeHKFilter, roomTypeMap]);

    // ==========================================
    // 3. EARLY RETURN
    // ==========================================
    if (!isOpen) return null;

    // ==========================================
    // 4. ACTION HANDLERS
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
    // 5. RENDER
    // ==========================================
    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* 5.1 HEADER */}
                <div className="flex shrink-0 items-start justify-between gap-4 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
                            <DoorOpen size={18} strokeWidth={1.75} className="text-ink-muted" />
                            Room Selection & Block Management
                        </h2>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium tabular-nums text-ink-soft">
                                {checkIn?.split('-').reverse().join('.')} — {checkOut?.split('-').reverse().join('.')}
                            </span>
                            {bookedRoomTypeCode && (
                                <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-soft">
                                    Booked: {bookedRoomTypeCode}
                                </span>
                            )}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        title="Close"
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted transition duration-150 motion-reduce:transition-none hover:bg-sunken hover:text-ink cursor-pointer"
                    >
                        <X size={18} strokeWidth={1.75} />
                    </button>
                </div>

                {/* 5.2 TOP CONTROL BAR: HOLD WITHOUT BLOCK & FILTERS */}
                <div className="flex shrink-0 flex-col gap-4 border-b border-line bg-canvas px-6 py-5">

                    {/* Top row: Remove block & cleanliness filter */}
                    <div className="flex flex-wrap items-center justify-between gap-4">

                        {/* Left: HK filters */}
                        <div className="flex flex-col gap-1.5">
                            <span className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                <Sparkles size={12} strokeWidth={1.75} /> Cleanliness / Status
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setActiveHKFilter('ALL')}
                                    className={`${CHIP_BASE} ${activeHKFilter === 'ALL' ? CHIP_ACTIVE : CHIP_IDLE}`}
                                >
                                    All <span className="tabular-nums opacity-70">({hkCounts.ALL})</span>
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

                        {/* Right: Unblocked (pool) button */}
                        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3 shadow-card">
                            <div className="text-right">
                                <h3 className="text-sm font-medium text-ink">Hold in Pool</h3>
                                <p className="text-xs text-ink-muted">
                                    Sell capacity without assigning a physical block.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={handleUnassign}
                                disabled={isUnassignLocked || selectedRoomId === null}
                                title={isUnassignLocked ? "The room block of a guest currently in house cannot be removed." : ""}
                                className={`${CHIP_BASE} h-9 px-3.5 ${
                                    selectedRoomId === null
                                        ? 'bg-ink text-paper-50'
                                        : isUnassignLocked
                                            ? 'cursor-not-allowed bg-paper-200 text-paper-500'
                                            : CHIP_IDLE
                                }`}
                            >
                                <Ban size={14} strokeWidth={1.75} />
                                {selectedRoomId === null ? 'No Block' : 'Remove Block'}
                            </button>
                        </div>

                    </div>

                    {/* Bottom row: Room type filters */}
                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
                        <span className="mr-2 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                            <Layers size={12} strokeWidth={1.75} /> Room Type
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
                                            Booked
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
                            <span>All Room Types</span>
                            <span className={`rounded-full px-1.5 text-[11px] font-medium tabular-nums ${
                                activeTypeFilter === 'ALL' ? 'bg-paper-50/20 text-paper-50' : 'bg-sunken text-ink-muted'
                            }`}>
                                {typeCounts.ALL || 0}
                            </span>
                        </button>
                    </div>
                </div>

                {/* 5.3 ROOM LIST (GROUPED BY FLOOR) */}
                <div className="custom-scrollbar flex-1 overflow-y-auto bg-canvas px-6 py-6">
                    {isLoading ? (
                        <div className="flex h-48 flex-col items-center justify-center text-ink-muted">
                            <Loader2 size={24} strokeWidth={1.75} className="mb-3 animate-spin motion-reduce:animate-none text-ink-faint" />
                            <p className="text-sm">Searching for available rooms...</p>
                        </div>
                    ) : isError ? (
                        <div className="flex h-48 flex-col items-center justify-center text-bad-fg">
                            <AlertTriangle size={24} strokeWidth={1.75} className="mb-3" />
                            <p className="text-sm">An error occurred while loading rooms.</p>
                        </div>
                    ) : visibleRoomCount === 0 ? (
                        <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-line bg-surface p-6 text-ink-muted">
                            <DoorClosed size={40} strokeWidth={1.5} className="mb-3 text-ink-faint" />
                            {activeTypeFilter !== 'ALL' || activeHKFilter !== 'ALL' ? (
                                <>
                                    <p className="text-sm font-medium text-ink-soft">
                                        No available rooms match the selected filters.
                                    </p>
                                    <p className="mb-4 mt-1 text-xs text-ink-muted">
                                        You can reset the filters to view other rooms.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => { setActiveTypeFilter('ALL'); setActiveHKFilter('ALL'); }}
                                        className="inline-flex h-9 items-center justify-center rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                                    >
                                        Clear Filters
                                    </button>
                                </>
                            ) : (
                                <p className="text-sm">No rooms are available in the hotel for these dates.</p>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-6">
                            {Object.keys(groupedRooms).sort((a, b) => {
                                if (a === 'Other') return 1;
                                if (b === 'Other') return -1;
                                return parseInt(a) - parseInt(b);
                            }).map((floor) => (
                                <div key={floor} className="rounded-xl border border-line bg-surface p-5 shadow-card">
                                    <h3 className="mb-4 flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                        {floor === 'Other' ? floor : `Floor ${floor}`}
                                        <span className="h-px flex-1 bg-line" aria-hidden="true" />
                                    </h3>
                                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                                        {groupedRooms[floor].map((room) => {
                                            const isSelected = selectedRoomId !== null && String(selectedRoomId) === String(room.id);
                                            const currentRoomTypeCode = resolveRoomTypeCode(room);
                                            const isMismatch = bookedRoomTypeCode && currentRoomTypeCode !== bookedRoomTypeCode;

                                            // Occupancy and cleanliness are separate channels: occupied (OC/OD) gets an ink stripe on the left; cleanliness gets a dot + text
                                            const hkTone = room.status === 'VC' || room.status === 'OC' ? 'ok' : room.status === 'VD' || room.status === 'OD' ? 'warn' : 'quiet';
                                            const isOccupied = room.status === 'OC' || room.status === 'OD';
                                            const hkLabel = room.status || 'Unknown';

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
                                                    {/* Occupied rooms: 3 px ink stripe on the left */}
                                                    {isOccupied && (
                                                        <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                                                    )}

                                                    {/* Selected indicator */}
                                                    {isSelected && (
                                                        <span className="absolute right-2 top-2 flex size-5 items-center justify-center rounded-full bg-ink text-paper-50">
                                                            <Check size={12} strokeWidth={2.25} />
                                                        </span>
                                                    )}

                                                    {/* Upgrade/Downgrade warning: with text */}
                                                    {isMismatch && (
                                                        <span
                                                            className="absolute -left-px -top-px z-10 inline-flex items-center gap-1 rounded-br-md border border-warn-line bg-warn-bg px-1.5 py-0.5 text-[10px] font-medium text-warn-fg"
                                                            title={`Different room type: booked (${bookedRoomTypeCode}), this room (${currentRoomTypeCode})`}
                                                        >
                                                            <AlertTriangle size={10} strokeWidth={2} /> Different Type
                                                        </span>
                                                    )}

                                                    {/* Cleanliness badge: dot + text */}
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

                {/* 5.4 FOOTER (CONFIRMATION AREA) */}
                <div className="flex shrink-0 items-center justify-between gap-4 rounded-b-2xl border-t border-line bg-canvas px-6 py-4">
                    <div className="min-w-0 flex-1">
                        {isDifferentRoomType ? (
                            <p className="flex items-center gap-1.5 text-xs font-medium text-warn-fg">
                                <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
                                The selected room ({selectedRoomTypeCode}) is different from the type the guest booked ({bookedRoomTypeCode})! (Upgrade / Downgrade)
                            </p>
                        ) : isUnassignLocked && selectedRoomId === currentRoomId ? (
                            <p className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">
                                <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0 text-warn-dot" />
                                The guest is currently in house. You can only move them by selecting another vacant room (Room Move).
                            </p>
                        ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleConfirm}
                            disabled={isLoading || isError || (!selectedRoomId && !isUnassignLocked && currentRoomId === null)}
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer"
                        >
                            Confirm Selection
                        </button>
                    </div>
                </div>

            </div>
        </div>
    );
};

export default RoomAssignmentModal;
