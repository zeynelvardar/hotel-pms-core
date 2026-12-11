/**
- ReservationCardModal (Stay Card)
- Rezervasyonun kontrat (tarih, acenta, fiyat, not, ODA BLOKAJI) detaylarını yönetir.
- Odadaki misafirleri listeler ve çift tıklamayla GuestCardModal'ı tetikler.
- Misafir kartı bu rezervasyon bağlamında açılır: yapılan düzenleme yalnızca bu rezervasyona
- özel (snapshot) kaydedilir; ortak misafir profili ve diğer rezervasyonlar etkilenmez.
 */

import { useState, useEffect, useMemo } from 'react';
import { getNextDay } from '../../utils/formatters';
import { useUpdateReservation, useReservationAction, useAgencyChoices, useReservationDetail } from '../../hooks/useHotelData';
import { X, Save, Users, Calendar, Building, CreditCard, FileText, Ban, Loader2, DoorOpen, UserPlus } from 'lucide-react';
import GuestCardModal from './GuestCardModal';
import RoomAssignmentModal from './RoomAssignmentModal';

// Ortak form sınıfları (brief: h-10 input, rounded-lg, border-control, mürekkep focus)
const FIELD_BASE = 'w-full h-10 rounded-lg border border-control bg-surface px-3 text-sm text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink read-only:bg-sunken read-only:text-ink-soft disabled:bg-sunken disabled:text-ink-soft disabled:border-line';
const LABEL = 'mb-1.5 flex items-center gap-1.5 text-xs font-medium text-ink-muted';
const SECTION_TITLE = 'text-[11px] font-medium uppercase tracking-wider text-ink-muted';
const BTN_PRIMARY = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_SECONDARY = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';
const BTN_GHOST = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer';
const BTN_DANGER = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-bad-fg px-4 text-sm font-medium text-surface transition duration-150 motion-reduce:transition-none hover:opacity-90 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';

const ReservationCardModal = ({ isOpen, onClose, reservationData }) => {
    // ==========================================
    // 1. YEREL DURUM (LOCAL STATE)
    // ==========================================
    const [formData, setFormData] = useState(null);
    const [isEditing, setIsEditing] = useState(false);

    // Alt Modallar
    const [selectedGuestId, setSelectedGuestId] = useState(null);
    const [isGuestCardOpen, setIsGuestCardOpen] = useState(false);
    const [isAddGuestOpen, setIsAddGuestOpen] = useState(false);
    const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);

    // ==========================================
    // 2. SUNUCU SORGULARI VE MUTASYONLAR
    // ==========================================
    const { data: agencyChoices, isLoading: isAgenciesLoading } = useAgencyChoices();
    const { data: freshReservation } = useReservationDetail(reservationData?.id, isOpen);

    const currentData = freshReservation ?? reservationData;

    const updateMutation = useUpdateReservation(() => {
        setIsEditing(false);
    });

    const { cancelRes, isCancelling } = useReservationAction();

    // ==========================================
    // 3. TÜRETİLMİŞ DURUMLAR
    // ==========================================
    // guest.id her zaman ortak profil kaydının id'sidir; ana ve ek misafirler arasında benzersizdir.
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
    // 4. YAŞAM DÖNGÜSÜ (EFFECTS)
    // ==========================================
    useEffect(() => {
        if (isOpen && currentData) {
            if (!isEditing) {
                setFormData({
                    id: currentData.id,
                    checkIn: currentData.check_in_date,
                    checkOut: currentData.check_out_date,
                    agency: currentData.agency || 'DIRECT',
                    totalPrice: currentData.total_price || '',
                    notes: currentData.notes || '',
                    status: currentData.status,
                    roomId: currentData.room_id || null,

                    _displayRoomNumber: currentData.room_number,
                    _displayRoomTypeCode: currentData.booked_room_type_code
                });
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
    // 5. İŞ MANTIĞI & KİLİTLER
    // ==========================================
    const isReadOnly = ['CHECKED_OUT', 'CANCELLED', 'NO_SHOW'].includes(formData.status);
    const isCheckInLocked = formData.status === 'IN_HOUSE';

    const getRoomLabel = () => {
        if (formData.roomId || formData._displayRoomNumber) {
            return formData._displayRoomNumber ? `${formData._displayRoomNumber} Numaralı Oda` : "Yeni Oda Atandı";
        }
        return `Blokajsız Bekliyor (${formData._displayRoomTypeCode})`;
    };

    const hasRoom = Boolean(formData.roomId || formData._displayRoomNumber);

    // ==========================================
    // 6. AKSİYON İŞLEYİCİLER
    // ==========================================
    const handleChange = (e) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    const handleRoomAssign = (newRoomId, newRoomNumber = null) => {
        setFormData(prev => ({
            ...prev,
            roomId: newRoomId,
            _displayRoomNumber: newRoomNumber
        }));
    };

    const handleCancelEdit = () => {
        setFormData({
            id: currentData.id,
            checkIn: currentData.check_in_date,
            checkOut: currentData.check_out_date,
            agency: currentData.agency || 'DIRECT',
            totalPrice: currentData.total_price || '',
            notes: currentData.notes || '',
            status: currentData.status,
            roomId: currentData.room_id || null,
            _displayRoomNumber: currentData.room_number,
            _displayRoomTypeCode: currentData.booked_room_type_code
        });
        setIsEditing(false);
    };

    const handleSave = (e) => {
        e.preventDefault();
        const payload = {
            check_in_date: formData.checkIn,
            check_out_date: formData.checkOut,
            agency: formData.agency,
            total_price: formData.totalPrice || '0.00',
            notes: formData.notes,
            room_id: formData.roomId
        };
        updateMutation.mutate({ id: formData.id, data: payload });
    };

    const handleCancelReservation = () => {
        const isConfirmed = window.confirm("Bu rezervasyonu IPTAL durumuna almak istediğinize emin misiniz? Bu işlem geri alınamaz.");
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
    // 7. EKRAN ÇİZİMİ (RENDER)
    // ==========================================
    return (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* Başlık */}
                <div className="flex shrink-0 items-start justify-between gap-4 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
                            <span>Rezervasyon Kartı</span>
                            <span className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs font-medium text-ink-soft">
                                Ref: #{formData.id}
                            </span>
                        </h2>

                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() => isEditing && setIsRoomModalOpen(true)}
                                disabled={!isEditing || isReadOnly}
                                title={isEditing && !isReadOnly ? "Oda blokajını değiştirmek için tıklayın" : ""}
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
                                Statü: {currentData.status_display}
                            </span>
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

                <div className="flex flex-1 flex-col overflow-hidden md:flex-row">

                    {/* Sol: Konaklama detayı */}
                    <div className="custom-scrollbar w-full overflow-y-auto border-line bg-canvas px-6 py-6 md:w-1/2 md:border-r">
                        <div className="mb-5 flex items-center justify-between">
                            <h3 className={SECTION_TITLE}>Konaklama Detayı</h3>
                            {!isReadOnly && !isEditing && (
                                <button type="button" onClick={() => setIsEditing(true)} className={`${BTN_GHOST} h-8 px-3`}>
                                    Düzenle
                                </button>
                            )}
                        </div>

                        <form id="res-card-form" onSubmit={handleSave} className="space-y-4">
                            <div>
                                <label className={`${LABEL} justify-between`}>
                                    <span className="flex items-center gap-1.5"><Building size={13} strokeWidth={1.75} /> Acenta / Kanal</span>
                                    {isAgenciesLoading && <Loader2 size={12} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none text-ink-faint" />}
                                </label>
                                <select name="agency" value={formData.agency} onChange={handleChange} disabled={!isEditing || isReadOnly || isAgenciesLoading} className={FIELD_BASE}>
                                    {agencyChoices?.map((choice) => (
                                        <option key={choice.value} value={choice.value}>
                                            {choice.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className={LABEL}>
                                        <Calendar size={13} strokeWidth={1.75} /> Check-in
                                    </label>
                                    <input type="date" name="checkIn" value={formData.checkIn} onChange={handleChange} disabled={!isEditing || isReadOnly || isCheckInLocked} className={`${FIELD_BASE} tabular-nums`} />
                                    {isCheckInLocked && <span className="mt-1.5 block text-[11px] font-medium text-ink-muted">Konaklayan misafir (kilitli)</span>}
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
                                    <CreditCard size={13} strokeWidth={1.75} /> Toplam Tutar (TRY)
                                </label>
                                <input type="number" step="0.01" name="totalPrice" value={formData.totalPrice} onChange={handleChange} disabled={!isEditing || isReadOnly} className={`${FIELD_BASE} text-right font-medium tabular-nums`} />
                            </div>
                            <div>
                                <label className={LABEL}>
                                    <FileText size={13} strokeWidth={1.75} /> Operasyonel Notlar
                                </label>
                                <textarea name="notes" value={formData.notes} onChange={handleChange} disabled={!isEditing || isReadOnly} rows="3" className={`${FIELD_BASE} h-auto resize-none py-2.5 custom-scrollbar`} />
                            </div>

                            <div className="mt-2 flex items-center justify-between border-t border-line pt-4">
                                {formData.status === 'RESERVED' && !isEditing && (
                                    <button type="button" onClick={handleCancelReservation} disabled={isCancelling} className={`${BTN_DANGER} h-8 px-3 text-xs`}>
                                        {isCancelling ? <Loader2 size={13} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <Ban size={13} strokeWidth={1.75} />}
                                        İptal Et
                                    </button>
                                )}

                                {isEditing && (
                                    <div className="flex w-full justify-end gap-2">
                                        <button type="button" onClick={handleCancelEdit} className={BTN_GHOST}>
                                            Vazgeç
                                        </button>
                                        <button type="submit" disabled={updateMutation.isPending} className={BTN_PRIMARY}>
                                            {updateMutation.isPending ? <Loader2 size={14} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <Save size={14} strokeWidth={1.75} />}
                                            Kaydet
                                        </button>
                                    </div>
                                )}
                            </div>
                        </form>
                    </div>

                    {/* Sağ: Odadaki misafirler */}
                    <div className="custom-scrollbar flex w-full flex-col overflow-y-auto bg-surface px-6 py-6 md:w-1/2">
                        <div className="mb-4 flex items-center justify-between border-b border-line pb-3">
                            <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                <Users size={14} strokeWidth={1.75} className="text-ink-muted" /> Odadaki Misafirler
                            </h3>
                            {!isReadOnly && (
                                <button
                                    type="button"
                                    onClick={() => setIsAddGuestOpen(true)}
                                    className={`${BTN_SECONDARY} h-8 px-3 text-xs`}
                                >
                                    <UserPlus size={13} strokeWidth={1.75} />
                                    Misafir Ekle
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
                                                <span>{g.tc_no || g.passport_no || 'Kimlik belirtilmemiş'}</span>
                                                <span aria-hidden="true">•</span>
                                                <span className={g.is_main ? 'font-medium text-ink-soft' : ''}>
                                                    {g.is_main ? '1. Misafir (Ana)' : `${index + 1}. Misafir`}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleGuestDoubleClick(g)}
                                        className={`${BTN_GHOST} h-8 px-2.5 text-xs`}
                                    >
                                        Düzenle
                                    </button>
                                </div>
                            ))}
                        </div>

                        <div className="mt-4 border-t border-line pt-4 text-center">
                            <p className="text-xs text-ink-faint">
                                Kimlik bilgilerini görmek veya düzenlemek için karta çift tıklayın veya Düzenle butonuna basın. Yapılan değişiklikler yalnızca bu rezervasyonu etkiler.
                            </p>
                        </div>
                    </div>

                </div>
            </div>

            {/* Rezervasyon bağlamında misafir düzenleme: yalnızca bu rezervasyonun snapshot'ı değişir. */}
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
