/**
 * Component opened when an occupied or out-of-order room is clicked. It shows
 * guest information and lets housekeeping actions (room status changes) be
 * performed with a single click.
 */

import { X, User, Calendar, BedDouble, Sparkles, AlertTriangle, ShieldAlert } from 'lucide-react';
import { useChangeRoomStatus } from '../../hooks/useHotelData';
import { formatDate } from '../../utils/formatters';

// Occupancy and cleanliness are separate channels. The cleanliness tone only carries the dot + badge.
const HK_TONE = {
    VC: 'ok',
    VD: 'warn',
    OC: 'ok',
    OD: 'warn',
    OOO: 'bad',
};

const HK_LABEL = {
    VC: 'Vacant Clean',
    VD: 'Vacant Dirty',
    OC: 'Occupied Clean',
    OD: 'Occupied Dirty',
    OOO: 'Out of Order',
};

// Full Tailwind class names are written out explicitly so the classes get compiled.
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

const RES_STATUS = {
    RESERVED: { label: 'Reserved', badge: 'bg-info-bg text-info-fg border-info-line' },
    IN_HOUSE: { label: 'In House', badge: 'bg-ink text-paper-50 border-ink' },
    CHECKED_OUT: { label: 'Checked Out', badge: 'bg-quiet-bg text-quiet-fg border-quiet-line' },
    CANCELLED: { label: 'Cancelled', badge: 'bg-bad-bg text-bad-fg border-bad-line' },
    NO_SHOW: { label: 'No-Show', badge: 'bg-bad-bg text-bad-fg border-bad-line' },
};

const RoomDetailModal = ({ isOpen, onClose, room }) => { // Parameters passed in from the parent component when it is rendered.
    const statusMutation = useChangeRoomStatus(); // Calling this sets up the request from useHotelData.

    if (!isOpen || !room) return null; // Render nothing if there is no room or the modal is closed

    const handleStatusChange = (newStatus) => { // Event handler triggered by the button onClick events.
        statusMutation.mutate( // The mutate function from useChangeRoomStatus sets TanStack Query's isPending flag to true, which disables the buttons, and the axios request is sent to the backend.
            { roomId: room.id, status: newStatus }, // First argument: the data object passed to the mutationFn in useChangeRoomStatus.
            { onSuccess: () => onClose() } // Close the modal once the server confirms success.
        );
    };

    const res = room.relevant_reservations?.[0]; // Current reservation, fetched from the backend via prefetch_related.
    const isDirty = room.status === 'VD' || room.status === 'OD'; // isDirty is true if the room is dirty
    const isOccupied = room.status === 'OC' || room.status === 'OD';

    const hkTone = HK_TONE[room.status] || 'quiet';
    const hkLabel = HK_LABEL[room.status] || room.status;
    const resStatus = res ? (RES_STATUS[res.status] || { label: res.status.replace('_', ' '), badge: TONE_BADGE.quiet }) : null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* Header */}
                <div className="flex items-start justify-between gap-3 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-[18px] font-semibold tracking-tight text-ink tabular-nums">
                            <BedDouble className="shrink-0 text-ink-muted" size={18} strokeWidth={1.75} />
                            Room {room.room_number}
                        </h2>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            {room.room_type_code && (
                                <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-soft">
                                    {room.room_type_code}
                                </span>
                            )}
                            <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${TONE_BADGE[hkTone]}`}>
                                <span className={`size-1.5 rounded-full ${TONE_DOT[hkTone]}`} aria-hidden="true" />
                                {hkLabel} ({room.status})
                            </span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        title="Close"
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted transition duration-150 hover:bg-sunken hover:text-ink motion-reduce:transition-none cursor-pointer"
                    >
                        <X size={18} strokeWidth={1.75} />
                    </button>
                </div>

                {/* Content */}
                <div className="space-y-6 px-6 py-6">
                    {/* Stay Details */}
                    <div>
                        <h3 className="mb-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">Guest & Stay</h3>
                        {res ? (
                            <div className={`relative space-y-3 overflow-hidden rounded-xl border border-line p-4 ${isOccupied ? 'bg-sunken' : 'bg-surface'}`}>
                                {isOccupied && (
                                    <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                                )}
                                <div className="flex items-center gap-2 text-sm font-medium text-ink">
                                    <User size={16} strokeWidth={1.75} className="text-ink-muted" />
                                    <span>{res.guest?.first_name} {res.guest?.last_name}</span>
                                </div>
                                <div className="flex items-center gap-1.5 text-sm text-ink-soft tabular-nums">
                                    <Calendar size={14} strokeWidth={1.75} className="text-ink-muted" />
                                    <span>{formatDate(res.check_in_date)} &rarr; {formatDate(res.check_out_date)}</span>
                                </div>
                                <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${resStatus.badge}`}>
                                    {resStatus.label}
                                </span>
                            </div>
                        ) : (
                            <div className="rounded-xl border border-line bg-canvas p-4 text-center">
                                <p className="text-sm text-ink-muted">There is no current stay in this room.</p>
                            </div>
                        )}
                    </div>

                    {/* Housekeeping Actions */}
                    <div>
                        <h3 className="mb-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">Room Status Actions</h3>
                        <div className="grid grid-cols-2 gap-3">
                            {isDirty ? (
                                <button
                                    type="button"
                                    onClick={() => handleStatusChange(room.status === 'VD' ? 'VC' : 'OC')}
                                    disabled={statusMutation.isPending}
                                    className="inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border border-ok-line bg-ok-bg p-3 text-xs font-medium text-ok-fg transition duration-150 hover:bg-ok-line motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer"
                                >
                                    <Sparkles size={18} strokeWidth={1.75} /> Mark Clean
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => handleStatusChange(room.status === 'VC' ? 'VD' : 'OD')}
                                    disabled={statusMutation.isPending}
                                    className="inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border border-warn-line bg-warn-bg p-3 text-xs font-medium text-warn-fg transition duration-150 hover:bg-warn-line motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer"
                                >
                                    <AlertTriangle size={18} strokeWidth={1.75} /> Mark Dirty
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => handleStatusChange(room.status === 'OOO' ? 'VD' : 'OOO')}
                                disabled={statusMutation.isPending}
                                className={`inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition duration-150 motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer ${
                                    room.status === 'OOO'
                                        ? 'border-line-strong bg-surface text-ink-soft hover:bg-sunken'
                                        : 'border-bad-line bg-bad-bg text-bad-fg hover:bg-bad-line'
                                }`}
                            >
                                <ShieldAlert size={18} strokeWidth={1.75} /> {room.status === 'OOO' ? 'Return to Service' : 'Set Out of Order (OOO)'}
                            </button>
                        </div>
                    </div>
                </div>

                {/* Footer bar */}
                <div className="flex items-center justify-end border-t border-line bg-canvas px-6 py-4">
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RoomDetailModal;
