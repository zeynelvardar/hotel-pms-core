/**
- ReservationCardModal (Stay Card)
- Manages the reservation contract details (dates, agency, price, notes, ROOM BLOCK).
- Lists the guests in the room and opens GuestCardModal on double-click.
- The guest card opens in the context of this reservation: edits are saved only to this reservation
- (snapshot); the shared guest profile and other reservations are not affected.
- Agency: dynamic list (AgencySelect). An inactive/deleted agency is kept on the existing record.
 */

import { useState, useEffect, useMemo } from 'react';
import { getNextDay } from '../../utils/formatters';
import { useUpdateReservation, useReservationAction, useReservationDetail } from '../../hooks/useHotelData';
import { X, Save, Users, Calendar, Building, CreditCard, FileText, Ban, Loader2, DoorOpen, UserPlus } from 'lucide-react';
import GuestCardModal from './GuestCardModal';
import RoomAssignmentModal from './RoomAssignmentModal';
import AgencySelect from './AgencySelect';

// Shared form classes (brief: h-10 input, rounded-lg, border-control, ink focus)
const FIELD_BASE = 'w-full h-10 rounded-lg border border-control bg-surface px-3 text-sm text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink read-only:bg-sunken read-only:text-ink-soft disabled:bg-sunken disabled:text-ink-soft disabled:border-line';
const LABEL = 'mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted';
const SECTION_TITLE = 'text-[11px] font-medium uppercase tracking-wider text-ink-muted';
const BTN_PRIMARY = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_SECONDARY = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_GHOST = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer';
const BTN_DANGER = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-bad-fg px-4 text-sm font-medium text-surface transition duration-150 motion-reduce:transition-none hover:opacity-90 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';

// Builds form state from server data (single source of truth on open, edit cancel, and sync)
const buildFormFromData = (data) => ({
    id: data.id,
    checkIn: data.check_in_date,
    checkOut: data.check_out_date,
    agency: data.agency ?? null,           // Agency PK; kept on the existing record even if inactive
    totalPrice: data.total_price || '',
    notes: data.notes || '',
    status: data.status,
    roomId: data.room_id || null,
    _displayRoomNumber: data.room_number,
    _displayRoomTypeCode: data.booked_room_type_code
});

const ReservationCardModal = ({ isOpen, onClose, reservationData }) => {
    // ==========================================
    // 1. LOCAL STATE
    // ==========================================
    const [formData, setFormData] = useState(null);
    const [isEditing, setIsEditing] = useState(false);

    // Child modals
    const [selectedGuestId, setSelectedGuestId] = useState(null);
    const [isGuestCardOpen, setIsGuestCardOpen] = useState(false);
    const [isAddGuestOpen, setIsAddGuestOpen] = useState(false);
    const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);

    // ==========================================
    // 2. SERVER QUERIES AND MUTATIONS
    // ==========================================
    const { data: freshReservation } = useReservationDetail(reservationData?.id, isOpen);

    const currentData = freshReservation ?? reservationData;

    const updateMutation = useUpdateReservation(() => {
        setIsEditing(false);
    });

    const { cancelRes, isCancelling } = useReservationAction();

    // ==========================================
    // 3. DERIVED STATE
    // ==========================================
    // guest.id is always the shared profile record's id; it is unique across the main and accompanying guests.
    const allGuests = useMemo(() => {
        if (!currentData) return [];
        return [
            ...(currentData.guest ? [{ ...currentData.guest, is_main: true }] : []),
            ...(currentData.accompanying_guests || []).map(g => ({ ...g, is_main: false }))
        ];
    }, [currentData]);

    const selectedGuest = useMemo(() => {
        if (!selectedGuestId) return null;
        return allGuests.find((g) => g.id === selectedGuestId) || null;
    }, [selectedGuestId, allGuests]);

    // ==========================================
    // 4. LIFECYCLE (EFFECTS)
    // ==========================================
    useEffect(() => {
        if (isOpen && currentData) {
            if (!isEditing) {
                setFormData(buildFormFromData(currentData));
            }
        } else if (!isOpen) {
            setIsEditing(false);
            setSelectedGuestId(null);
            setIsGuestCardOpen(false);
            setIsAddGuestOpen(false);
            setIsRoomModalOpen(false);
        }
    }, [isOpen, currentData, isEditing]);

    if (!isOpen || !currentData || !formData) return null;

    // ==========================================
    // 5. BUSINESS LOGIC & LOCKS
    // ==========================================
    const isReadOnly = ['CHECKED_OUT', 'CANCELLED', 'NO_SHOW'].includes(formData.status);
    const isCheckInLocked = formData.status === 'IN_HOUSE';

    const getRoomLabel = () => {
        if (formData.roomId || formData._displayRoomNumber) {
            return formData._displayRoomNumber ? `Room ${formData._displayRoomNumber}` : "New Room Assigned";
        }
        return `Waiting without block (${formData._displayRoomTypeCode})`;
    };

    const hasRoom = Boolean(formData.roomId || formData._displayRoomNumber);

    // ==========================================
    // 6. ACTION HANDLERS
    // ==========================================
    const handleChange = (e) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    const handleAgencyChange = (agencyId) => {
        setFormData(prev => ({ ...prev, agency: agencyId }));
    };

    const handleRoomAssign = (newRoomId, newRoomNumber = null) => {
        setFormData(prev => ({
            ...prev,
            roomId: newRoomId,
            _displayRoomNumber: newRoomNumber
        }));
    };

    const handleCancelEdit = () => {
        setFormData(buildFormFromData(currentData));
        setIsEditing(false);
    };

    const handleSave = (e) => {
        e.preventDefault();
        const payload = {
            check_in_date: formData.checkIn,
            check_out_date: formData.checkOut,
            total_price: formData.totalPrice || '0.00',
            notes: formData.notes,
            room_id: formData.roomId
        };
        // Agency is sent only if it changed; this keeps an inactive agency record intact.
        if (formData.agency !== (currentData.agency ?? null)) {
            payload.agency = formData.agency;
        }
        updateMutation.mutate({ id: formData.id, data: payload });
    };

    const handleCancelReservation = () => {
        const isConfirmed = window.confirm("Are you sure you want to CANCEL this reservation? This action cannot be undone.");
        if (isConfirmed) {
            cancelRes(formData.id);
            onClose();
        }
    };

    const handleGuestDoubleClick = (guest) => {
        setSelectedGuestId(guest.id);
        setIsGuestCardOpen(true);
    };

    // ==========================================
    // 7. RENDER
    // ==========================================
    return (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* Header */}
                <div className="flex shrink-0 items-start justify-between gap-4 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
                            <span>Reservation Card</span>
                            <span className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs font-medium text-ink-soft">
                                Ref: #{formData.id}
                            </span>
                        </h2>

                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => isEditing && setIsRoomModalOpen(true)}
                                disabled={!isEditing || isReadOnly}
                                title={isEditing && !isReadOnly ? "Click to change the room block" : ""}
                                className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition duration-150 motion-reduce:transition-none
                                    ${hasRoom
                                        ? 'border-info-line bg-info-bg text-info-fg'
                                        : 'border-warn-line bg-warn-bg text-warn-fg'}
                                    ${isEditing && !isReadOnly ? 'cursor-pointer hover:brightness-95' : 'cursor-default'}
                                `}
                            >
                                <span className={`size-1.5 rounded-full ${hasRoom ? 'bg-info-dot' : 'bg-warn-dot'}`} aria-hidden="true" />
                                <DoorOpen size={12} strokeWidth={1.75} />
                                {getRoomLabel()}
                            </button>
                            <span className="text-xs text-ink-muted">
                                Status: {currentData.status_display}
                            </span>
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

                <div className="flex flex-1 flex-col overflow-hidden md:flex-row">

                    {/* Left: Stay details */}
                    <div className="custom-scrollbar w-full overflow-y-auto border-line bg-canvas px-6 py-6 md:w-1/2 md:border-r">
                        <div className="mb-5 flex items-center justify-between">
                            <h3 className={SECTION_TITLE}>Stay Details</h3>
                            {!isReadOnly && !isEditing && (
                                <button type="button" onClick={() => setIsEditing(true)} className={`${BTN_GHOST} h-8 px-3`}>
                                    Edit
                                </button>
                            )}
                        </div>

                        <form id="res-card-form" onSubmit={handleSave} className="space-y-4">
                            <div>
                                <label className={LABEL}>
                                    <Building size={13} strokeWidth={1.75} /> Agency / Channel
                                </label>
                                <AgencySelect
                                    value={formData.agency}
                                    onChange={handleAgencyChange}
                                    disabled={!isEditing || isReadOnly || updateMutation.isPending}
                                    fallbackLabel={currentData.agency_display ? `${currentData.agency_display} (inactive)` : null}
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={LABEL}>
                                        <Calendar size={13} strokeWidth={1.75} /> Check-in
                                    </label>
                                    <input type="date" name="checkIn" value={formData.checkIn} onChange={handleChange} disabled={!isEditing || isReadOnly || isCheckInLocked} className={`${FIELD_BASE} tabular-nums`} />
                                    {isCheckInLocked && <span className="mt-1.5 block text-[11px] font-medium text-ink-muted">Guest in house (locked)</span>}
                                </div>
                                <div>
                                    <label className={LABEL}>
                                        <Calendar size={13} strokeWidth={1.75} /> Check-out
                                    </label>
                                    <input type="date" name="checkOut" value={formData.checkOut} onChange={handleChange} min={formData.checkIn ? getNextDay(formData.checkIn) : ''} disabled={!isEditing || isReadOnly} className={`${FIELD_BASE} tabular-nums`} />
                                </div>
                            </div>

                            <div>
                                <label className={LABEL}>
                                    <CreditCard size={13} strokeWidth={1.75} /> Total Amount (TRY)
                                </label>
                                <input type="number" step="0.01" name="totalPrice" value={formData.totalPrice} onChange={handleChange} disabled={!isEditing || isReadOnly} className={`${FIELD_BASE} text-right font-medium tabular-nums`} />
                            </div>
                            <div>
                                <label className={LABEL}>
                                    <FileText size={13} strokeWidth={1.75} /> Operational Notes
                                </label>
                                <textarea name="notes" value={formData.notes} onChange={handleChange} disabled={!isEditing || isReadOnly} rows="3" className={`${FIELD_BASE} h-auto resize-none py-2.5 custom-scrollbar`} />
                            </div>

                            <div className="mt-2 flex items-center justify-between border-t border-line pt-4">
                                {formData.status === 'RESERVED' && !isEditing && (
                                    <button type="button" onClick={handleCancelReservation} disabled={isCancelling} className={`${BTN_DANGER} h-8 px-3 text-xs`}>
                                        {isCancelling ? <Loader2 size={13} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <Ban size={13} strokeWidth={1.75} />}
                                        Cancel Reservation
                                    </button>
                                )}

                                {isEditing && (
                                    <div className="flex w-full justify-end gap-2">
                                        <button type="button" onClick={handleCancelEdit} className={BTN_GHOST}>
                                            Discard
                                        </button>
                                        <button type="submit" disabled={updateMutation.isPending} className={BTN_PRIMARY}>
                                            {updateMutation.isPending ? <Loader2 size={14} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <Save size={14} strokeWidth={1.75} />}
                                            Save
                                        </button>
                                    </div>
                                )}
                            </div>
                        </form>
                    </div>

                    {/* Right: Guests in the room */}
                    <div className="custom-scrollbar flex w-full flex-col overflow-y-auto bg-surface px-6 py-6 md:w-1/2">
                        <div className="mb-4 flex items-center justify-between border-b border-line pb-3">
                            <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                <Users size={14} strokeWidth={1.75} className="text-ink-muted" /> Guests in Room
                            </h3>
                            {!isReadOnly && (
                                <button
                                    type="button"
                                    onClick={() => setIsAddGuestOpen(true)}
                                    className={`${BTN_SECONDARY} h-8 px-3 text-xs`}
                                >
                                    <UserPlus size={13} strokeWidth={1.75} />
                                    Add Guest
                                </button>
                            )}
                        </div>

                        <div className="flex-1 space-y-3">
                            {allGuests.map((g, index) => (
                                <div
                                    key={g.id || index}
                                    onDoubleClick={() => handleGuestDoubleClick(g)}
                                    className="group relative flex cursor-pointer items-center justify-between overflow-hidden rounded-xl border border-line bg-surface p-3.5 transition duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-canvas"
                                >
                                    {g.is_main && <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />}
                                    <div className="flex items-center gap-3">
                                        <div className={`flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${g.is_main ? 'bg-ink text-paper-50' : 'border border-line bg-sunken text-ink-soft'}`}>
                                            {g.first_name ? g.first_name.charAt(0) : '?'}
                                        </div>
                                        <div>
                                            <p className="text-sm font-medium text-ink">{g.first_name} {g.last_name}</p>
                                            <div className="mt-0.5 flex items-center gap-2 font-mono text-xs text-ink-muted">
                                                <span>{g.tc_no || g.passport_no || 'No ID provided'}</span>
                                                <span aria-hidden="true">•</span>
                                                <span className={g.is_main ? 'font-medium text-ink-soft' : ''}>
                                                    {g.is_main ? 'Guest 1 (Main)' : `Guest ${index + 1}`}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleGuestDoubleClick(g)}
                                        className={`${BTN_GHOST} h-8 px-2.5 text-xs`}
                                    >
                                        Edit
                                    </button>
                                </div>
                            ))}
                        </div>

                        <div className="mt-4 border-t border-line pt-4 text-center">
                            <p className="text-xs text-ink-faint">
                                Double-click a card or press Edit to view or change identity details. Changes only affect this reservation.
                            </p>
                        </div>
                    </div>

                </div>
            </div>

            {/* Guest editing within the reservation context: only this reservation's snapshot changes. */}
            {isGuestCardOpen && selectedGuest && (
                <GuestCardModal
                    isOpen={isGuestCardOpen}
                    onClose={() => {
                        setIsGuestCardOpen(false);
                        setSelectedGuestId(null);
                    }}
                    guestData={selectedGuest}
                    reservationId={currentData.id}
                    isMain={selectedGuest.is_main}
                    isReadOnly={isReadOnly}
                />
            )}

            {isAddGuestOpen && (
                <GuestCardModal
                    isOpen={isAddGuestOpen}
                    onClose={() => setIsAddGuestOpen(false)}
                    guestData={null}
                    reservationId={currentData.id}
                    isReadOnly={false}
                />
            )}

            {isRoomModalOpen && (
                <RoomAssignmentModal
                    isOpen={isRoomModalOpen}
                    onClose={() => setIsRoomModalOpen(false)}
                    onAssign={handleRoomAssign}
                    checkIn={formData.checkIn}
                    checkOut={formData.checkOut}
                    currentRoomId={formData.roomId}
                    reservationStatus={formData.status}
                    bookedRoomTypeCode={formData._displayRoomTypeCode}
                />
            )}
        </div>
    );
};

export default ReservationCardModal;
