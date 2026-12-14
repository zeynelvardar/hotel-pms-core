/**
 * GuestCardModal (Guest Profile / KBS Registration Card)
 * Handles adding an accompanying guest (create), reservation-specific editing (reservation-edit),
 * and profile editing (profile) flows.
 *
 * Contexts:
 * - create: no guestData. An accompanying guest is added using reservationId.
 * - reservation-edit: guestData + reservationId present. Changes are written ONLY to this reservation's
 *   snapshot; the shared Guest profile and other reservations are not affected.
 * - profile: guestData present, no reservationId (CRM). The shared profile is updated.
 *
 * Repeat Guest (409 guest_identity_conflict):
 * - Add mode: the user is asked Yes/No. Yes links the existing guest (guest.id)
 *   and resubmits the request once. No focuses the identity field.
 * - Edit modes: the existing record cannot be linked to another guest. The user can only
 *   correct the identity number.
 */

import { useState, useEffect, useRef } from 'react';
import { maskDateInput, parseMaskedDateToISO } from '../../utils/formatters';
import { validateTCKN, validatePassport } from '../../utils/validators';
import { isGuestIdentityConflict, getConflictGuest } from '../../utils/guestConflict';
import { useAddAccompanyingGuest, useUpdateGuest, useUpdateReservationGuest } from '../../hooks/useHotelData';
import { X, Save, User, Mail, Phone, Hash, CalendarDays, CheckCircle2, XCircle, Loader2, ShieldCheck, Info, Link2 } from 'lucide-react';
import toast from 'react-hot-toast';

// For a linked guest, first and last name come from the record; manual edits would break the link.
const LINKED_LOCKED_FIELDS = ['firstName', 'lastName'];
// If the identity changes, the old link is no longer valid and is removed.
const IDENTITY_FIELDS = ['identityType', 'identityNumber'];

// Shared form classes (brief: h-10 input, rounded-lg, border-control, ink focus)
const FIELD_BASE = 'w-full h-10 rounded-lg border border-control bg-surface px-3 text-sm text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-sunken disabled:text-ink-soft disabled:border-line';
const LABEL = 'mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted';
const BTN_PRIMARY = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_SECONDARY = 'inline-flex h-8 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_GHOST = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer';

const toDDMMYYYY = (isoDate) => {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.split('-');
    return `${d}.${m}.${y}`;
};

const EMPTY_GUEST_FORM = {
    firstName: '',
    lastName: '',
    identityType: 'tc',
    identityNumber: '',
    birthDate: '',
    gender: 'U',
    email: '',
    phone: ''
};

// guestId is sent only in add mode, when the user confirms the existing guest.
const buildGuestPayload = (data, guestId = null) => {
    const identity = data.identityNumber?.trim() || null;
    return {
        ...(guestId ? { id: guestId } : {}),
        first_name: data.firstName.trim(),
        last_name: data.lastName.trim(),
        tc_no: data.identityType === 'tc' ? identity : null,
        passport_no: data.identityType === 'passport' ? identity : null,
        birth_date: parseMaskedDateToISO(data.birthDate) || null,
        gender: data.gender,
        email: data.email?.trim() || null,
        phone: data.phone?.trim() || null
    };
};

const warnLinkedLock = () =>
    toast('This guest is linked to an existing record. First and last name cannot be changed; changing the ID will break the link.', {
        id: 'linked-guest-lock',
        icon: '⚠️',
        duration: 4000,
    });

const GuestCardModal = ({ isOpen, onClose, guestData, isReadOnly, reservationId, isMain = false }) => {
    const isCreateMode = !guestData;
    // Editing opened from within a reservation: only this reservation's snapshot changes.
    const isReservationEdit = !isCreateMode && Boolean(reservationId);
    // For closed reservations the backend rejects identity changes; fields are locked from the start.
    const identityLocked = isReservationEdit && Boolean(isReadOnly);

    const [formData, setFormData] = useState(() => {
        return isCreateMode ? EMPTY_GUEST_FORM : null;
    });
    const [isEditing, setIsEditing] = useState(isCreateMode);
    const [identityStatus, setIdentityStatus] = useState(null);
    // In add mode: the id (guest.id) of the record linked to this guest
    const [linkedGuestId, setLinkedGuestId] = useState(null);
    // Pending conflict in the form { existing, data, readOnly }
    const [conflict, setConflict] = useState(null);

    const identityRef = useRef(null);

    // Shared profile update (CRM / profile context only)
    const updateGuestMutation = useUpdateGuest(() => {
        setIsEditing(false);
    });

    // Reservation-specific update: the card closes on success (the guest id may also change if the identity changes).
    const updateReservationGuestMutation = useUpdateReservationGuest(() => {
        onClose();
    });

    const addGuestMutation = useAddAccompanyingGuest(() => {
        onClose();
    });

    useEffect(() => {
        if (isOpen && !isCreateMode && !isEditing && guestData) {
            setFormData({
                id: guestData.id,
                firstName: guestData.first_name || '',
                lastName: guestData.last_name || '',
                identityType: guestData.tc_no ? 'tc' : 'passport',
                identityNumber: guestData.tc_no || guestData.passport_no || '',
                birthDate: toDDMMYYYY(guestData.birth_date),
                gender: guestData.gender || 'U',
                email: guestData.email || '',
                phone: guestData.phone || ''
            });
            setIdentityStatus(null);
        }
    }, [isOpen, guestData, isEditing, isCreateMode]);

    useEffect(() => {
        if (!formData?.identityNumber || formData.identityNumber.length < 7) {
            setIdentityStatus(null);
            return;
        }

        if (formData.identityType === 'tc') {
            setIdentityStatus(validateTCKN(formData.identityNumber) ? 'valid' : 'invalid');
        } else {
            setIdentityStatus(validatePassport(formData.identityNumber) ? 'valid' : 'invalid');
        }
    }, [formData?.identityNumber, formData?.identityType]);

    if (!isOpen || !formData) return null;

    // ==========================================
    // REPEAT GUEST CONFLICT FLOW
    // ==========================================

    // Submits with explicit parameters. Because state updates are asynchronous,
    // on resubmission after "Yes" the most current data is passed directly as an argument.
    const submitGuest = (data, guestId, attempt) => {
        const payload = buildGuestPayload(data, guestId);
        const onError = (error) => handleSubmitError(error, { data, attempt });

        if (isCreateMode) {
            addGuestMutation.mutate({ reservationId, data: payload }, { onError });
        } else if (isReservationEdit) {
            updateReservationGuestMutation.mutate(
                { reservationId, guestId: data.id, isMain, data: payload },
                { onError }
            );
        } else {
            updateGuestMutation.mutate({ id: data.id, data: payload }, { onError });
        }
    };

    const handleSubmitError = (error, { data, attempt }) => {
        if (!isGuestIdentityConflict(error)) return;

        const existing = getConflictGuest(error);
        if (!existing) {
            toast.error('Could not retrieve identity conflict details. Please try again.');
            return;
        }

        if (!isCreateMode) {
            setConflict({ existing, data, readOnly: true });
            return;
        }

        // If a second 409 arrives after "Yes", do not loop.
        if (attempt > 1) {
            toast.error('The guest identity conflict could not be resolved. Please check the details.');
            return;
        }

        setConflict({ existing, data, readOnly: false });
    };

    const handleAcceptExisting = () => {
        const { existing, data } = conflict;
        const merged = {
            ...data,
            firstName: existing.first_name,
            lastName: existing.last_name,
        };

        setConflict(null);
        setLinkedGuestId(existing.id);
        setFormData(merged);
        submitGuest(merged, existing.id, 2);
    };

    const handleRejectExisting = () => {
        setConflict(null);
        identityRef.current?.focus();
    };

    // ==========================================
    // EVENT HANDLERS
    // ==========================================

    const handleChange = (e) => {
        const { name, value } = e.target;

        if (linkedGuestId && LINKED_LOCKED_FIELDS.includes(name)) {
            warnLinkedLock();
            return;
        }

        if (IDENTITY_FIELDS.includes(name)) {
            setLinkedGuestId(null);
            setConflict(null);
        }

        setFormData(prev => ({ ...prev, [name]: value }));
    };

    const handleBirthDateChange = (e) => {
        setFormData(prev => ({ ...prev, birthDate: maskDateInput(e.target.value) }));
    };

    const handleSave = (e) => {
        e.preventDefault();

        if (identityStatus === 'invalid') {
            toast.error('Please enter a valid ID or passport number.');
            return;
        }

        submitGuest(formData, isCreateMode ? linkedGuestId : null, 1);
    };

    const isPending = isCreateMode
        ? addGuestMutation.isPending
        : isReservationEdit
            ? updateReservationGuestMutation.isPending
            : updateGuestMutation.isPending;

    // Identity field state classes (error: bad; valid: ok; neutral: control)
    const identityStateClass =
        identityStatus === 'invalid'
            ? 'border-bad-dot bg-bad-bg/50 focus:border-bad-dot focus:ring-bad-dot'
            : identityStatus === 'valid'
                ? 'border-ok-dot bg-ok-bg/50 focus:border-ok-dot focus:ring-ok-dot'
                : '';

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* Header */}
                <div className="flex shrink-0 items-center justify-between rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface font-semibold text-ink">
                            {formData.firstName ? formData.firstName.charAt(0) : <User size={18} strokeWidth={1.75} className="text-ink-muted" />}
                        </div>
                        <div className="min-w-0">
                            <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-ink">
                                {isCreateMode ? 'New Guest' : `${formData.firstName} ${formData.lastName}`}
                                {isCreateMode && linkedGuestId && (
                                    <span className="inline-flex items-center gap-1 rounded-md border border-info-line bg-info-bg px-2 py-0.5 text-xs font-medium text-info-fg">
                                        <Link2 size={11} strokeWidth={1.75} /> Linked to existing record
                                    </span>
                                )}
                            </h2>
                            {!isCreateMode && (
                                <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted">
                                    <ShieldCheck size={12} strokeWidth={1.75} className="text-ink-soft" />
                                    {isReservationEdit ? 'Reservation-Specific Guest Data' : 'Guest Profile'} (ID: <span className="font-mono tabular-nums">{formData.id}</span>)
                                </p>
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

                {/* Body */}
                <div className="custom-scrollbar overflow-y-auto bg-surface px-6 py-6">
                    {!isCreateMode && isReadOnly && !isEditing && (
                        <div className="mb-6 flex items-start gap-2 rounded-lg border border-line bg-canvas p-3">
                            <Info size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-ink-muted" />
                            <p className="text-xs leading-relaxed text-ink-soft">
                                {isReservationEdit ? (
                                    <>This record is protected because it belongs to a <b className="font-medium text-ink">past/closed reservation</b>. If you want to correct a name or contact detail <b className="font-medium text-ink">for this reservation only</b>, you can <button type="button" onClick={() => setIsEditing(true)} className="font-medium text-ink underline underline-offset-2 cursor-pointer">open edit mode</button>. The ID number cannot be changed.</>
                                ) : (
                                    <>This record is protected because it belongs to a <b className="font-medium text-ink">past/closed reservation</b>. However, if you want to correct an error in this guest profile, you can <button type="button" onClick={() => setIsEditing(true)} className="font-medium text-ink underline underline-offset-2 cursor-pointer">open edit mode</button>.</>
                                )}
                            </p>
                        </div>
                    )}

                    {isReservationEdit && isEditing && (
                        <div className="mb-6 flex items-start gap-2 rounded-lg border border-info-line bg-info-bg p-3">
                            <Info size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-info-fg" />
                            <p className="text-xs leading-relaxed text-info-fg">
                                Your changes will affect <b className="font-semibold">only this reservation</b>. The guest's shared profile and other reservations will not change.
                            </p>
                        </div>
                    )}

                    {/* Identity conflict notice (inline) */}
                    {conflict && (
                        <div className="mb-6 flex flex-col gap-3 rounded-lg border border-warn-line bg-warn-bg p-4">
                            <p className="text-sm text-warn-fg">
                                {conflict.readOnly ? (
                                    <>This ID number is registered to <b className="font-semibold">{conflict.existing.first_name} {conflict.existing.last_name}</b>. This record cannot be linked to this guest; please correct the ID number.</>
                                ) : (
                                    <>This national ID (TC) number is registered to <b className="font-semibold">{conflict.existing.first_name} {conflict.existing.last_name}</b>. Should the existing guest details be used?</>
                                )}
                            </p>
                            <div className="flex justify-end gap-2">
                                {conflict.readOnly ? (
                                    <button type="button" onClick={handleRejectExisting} className={BTN_SECONDARY}>
                                        OK
                                    </button>
                                ) : (
                                    <>
                                        <button type="button" onClick={handleAcceptExisting} disabled={isPending} className={BTN_PRIMARY + ' h-8 px-3 text-xs'}>
                                            Yes
                                        </button>
                                        <button type="button" onClick={handleRejectExisting} className={BTN_SECONDARY}>
                                            No
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    )}

                    <div className="mb-5 flex items-center justify-between">
                        <h3 className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                            Identity & Contact Details
                        </h3>
                        {!isCreateMode && !isReadOnly && !isEditing && (
                            <button
                                type="button"
                                onClick={() => setIsEditing(true)}
                                className={BTN_SECONDARY}
                            >
                                {isReservationEdit ? 'Edit Details' : 'Edit Profile'}
                            </button>
                        )}
                    </div>

                    <form id="guest-profile-form" onSubmit={handleSave} className="space-y-5">
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                            <div>
                                <label className={LABEL}>First Name</label>
                                <input required type="text" name="firstName" value={formData.firstName} onChange={handleChange} disabled={!isEditing} className={FIELD_BASE} />
                            </div>
                            <div>
                                <label className={LABEL}>Last Name</label>
                                <input required type="text" name="lastName" value={formData.lastName} onChange={handleChange} disabled={!isEditing} className={FIELD_BASE} />
                            </div>
                            <div>
                                <label className={LABEL}>Gender</label>
                                <select name="gender" value={formData.gender} onChange={handleChange} disabled={!isEditing} className={FIELD_BASE}>
                                    <option value="U">Not specified</option>
                                    <option value="M">Male</option>
                                    <option value="F">Female</option>
                                </select>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                            <div>
                                <label className={LABEL}>ID Type</label>
                                <select name="identityType" value={formData.identityType} onChange={handleChange} disabled={!isEditing || identityLocked} className={FIELD_BASE}>
                                    <option value="tc">National ID (TC)</option>
                                    <option value="passport">Passport No</option>
                                </select>
                            </div>
                            <div>
                                <label className={LABEL}><Hash size={12} strokeWidth={1.75} /> ID / Passport No</label>
                                <div className="relative">
                                    <input
                                        ref={identityRef}
                                        required
                                        type="text"
                                        name="identityNumber"
                                        value={formData.identityNumber}
                                        onChange={handleChange}
                                        disabled={!isEditing || identityLocked}
                                        maxLength={formData.identityType === 'tc' ? 11 : 15}
                                        className={`${FIELD_BASE} pr-9 tabular-nums ${identityStateClass}`}
                                    />
                                    <div className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
                                        {identityStatus === 'valid' && <CheckCircle2 size={15} strokeWidth={1.75} className="text-ok-dot" />}
                                        {identityStatus === 'invalid' && <XCircle size={15} strokeWidth={1.75} className="text-bad-dot" />}
                                    </div>
                                </div>
                                {identityStatus === 'invalid' && <p className="mt-1.5 text-xs font-medium text-bad-fg">Invalid format</p>}
                            </div>
                            <div>
                                <label className={LABEL}><CalendarDays size={12} strokeWidth={1.75} /> Date of Birth</label>
                                <input type="text" name="birthDate" value={formData.birthDate} onChange={handleBirthDateChange} disabled={!isEditing} placeholder="DD.MM.YYYY" maxLength={10} className={`${FIELD_BASE} tabular-nums`} />
                            </div>
                        </div>

                        <hr className="border-line" />

                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div>
                                <label className={LABEL}><Phone size={12} strokeWidth={1.75} /> Phone</label>
                                <input type="text" name="phone" value={formData.phone} onChange={handleChange} disabled={!isEditing} placeholder="e.g. 05xx xxx xx xx" className={`${FIELD_BASE} tabular-nums`} />
                            </div>
                            <div>
                                <label className={LABEL}><Mail size={12} strokeWidth={1.75} /> Email</label>
                                <input type="email" name="email" value={formData.email} onChange={handleChange} disabled={!isEditing} placeholder="e.g. example@email.com" className={FIELD_BASE} />
                            </div>
                        </div>
                    </form>
                </div>

                {/* Footer */}
                <div className="flex shrink-0 items-center justify-end gap-3 rounded-b-2xl border-t border-line bg-canvas px-6 py-4">
                    {isEditing ? (
                        <>
                            <button
                                type="button"
                                onClick={() => isCreateMode ? onClose() : setIsEditing(false)}
                                className={BTN_GHOST}
                            >
                                Discard
                            </button>
                            <button
                                form="guest-profile-form"
                                type="submit"
                                disabled={isPending || identityStatus === 'invalid'}
                                className={BTN_PRIMARY}
                            >
                                {isPending ? <Loader2 size={15} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <Save size={15} strokeWidth={1.75} />}
                                {isCreateMode ? 'Add Guest' : isReservationEdit ? 'Save for This Reservation' : 'Save Profile'}
                            </button>
                        </>
                    ) : (
                        <button type="button" onClick={onClose} className={BTN_SECONDARY + ' h-9 px-6 text-sm'}>
                            Close
                        </button>
                    )}
                </div>

            </div>
        </div>
    );
};

export default GuestCardModal;
