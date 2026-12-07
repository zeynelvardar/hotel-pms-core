/**
- ReservationCardModal (Stay Card)
- Rezervasyonun kontrat (tarih, acenta, fiyat, not, ODA BLOKAJI) detaylarını yönetir.
- Odadaki misafirleri listeler ve çift tıklamayla GuestCardModal'ı tetikler.
 */

import { useState, useEffect, useMemo } from 'react';
import { getNextDay } from '../../utils/formatters';
import { useUpdateReservation, useReservationAction, useAgencyChoices, useReservationDetail } from '../../hooks/useHotelData';
import { X, Save, Users, Calendar, Building, CreditCard, FileText, Ban, Loader2, DoorOpen, UserPlus } from 'lucide-react';
import GuestCardModal from './GuestCardModal';
import RoomAssignmentModal from './RoomAssignmentModal';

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
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl flex flex-col max-h-[90vh] overflow-hidden relative">
                
                <div className="flex items-center justify-between px-6 py-4 bg-slate-800 text-white">
                    <div>
                        <h2 className="text-lg font-bold flex items-center gap-2">
                            <span>Rezervasyon Kartı</span>
                            <span className="text-xs bg-slate-700 px-2 py-0.5 rounded-full border border-slate-600">
                                Ref: #{formData.id}
                            </span>
                        </h2>
                        
                        <div className="flex items-center gap-2 mt-1.5">
                            <button
                                type="button"
                                onClick={() => isEditing && setIsRoomModalOpen(true)}
                                disabled={!isEditing || isReadOnly}
                                className={`text-[11px] font-bold px-2 py-0.5 rounded border transition-colors flex items-center gap-1
                                    ${(!formData.roomId && !formData._displayRoomNumber) 
                                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/50' 
                                        : 'bg-blue-500/20 text-blue-300 border-blue-500/50'}
                                    ${isEditing && !isReadOnly ? 'cursor-pointer hover:bg-slate-700 hover:border-slate-400' : 'cursor-default'}
                                `}
                                title={isEditing && !isReadOnly ? "Oda blokajını değiştirmek için tıklayın" : ""}
                            >
                                <DoorOpen size={12} />
                                {getRoomLabel()}
                            </button>
                            <span className="text-xs text-slate-300 opacity-80">
                                Statü: {currentData.status_display}
                            </span>
                        </div>
                    </div>
                    <button onClick={onClose} className="p-2 hover:bg-slate-700 rounded-full transition cursor-pointer">
                        <X size={20} />
                    </button>
                </div>

                <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
                    
                    <div className="w-full md:w-1/2 p-6 overflow-y-auto border-r border-slate-100 bg-slate-50/50">
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Konaklama Detayı</h3>
                            {!isReadOnly && !isEditing && (
                                <button type="button" onClick={() => setIsEditing(true)} className="text-xs font-bold text-blue-600 hover:text-blue-700 cursor-pointer px-2 py-1 rounded hover:bg-blue-50 transition">
                                    Düzenle
                                </button>
                            )}
                        </div>

                        <form id="res-card-form" onSubmit={handleSave} className="space-y-4">
                            <div>
                                <label className="flex items-center justify-between text-xs font-semibold text-slate-600 mb-1">
                                    <span className="flex items-center gap-1.5"><Building size={14} /> Acenta / Kanal</span>
                                    {isAgenciesLoading && <Loader2 size={12} className="animate-spin text-blue-500" />}
                                </label>
                                <select name="agency" value={formData.agency} onChange={handleChange} disabled={!isEditing || isReadOnly || isAgenciesLoading} className="w-full border border-slate-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white disabled:bg-slate-100 disabled:text-slate-500">
                                    {agencyChoices?.map((choice) => (
                                        <option key={choice.value} value={choice.value}>
                                            {choice.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                                        <Calendar size={14} /> Check-in
                                    </label>
                                    <input type="date" name="checkIn" value={formData.checkIn} onChange={handleChange} disabled={!isEditing || isReadOnly || isCheckInLocked} className="w-full border border-slate-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white disabled:bg-slate-100 disabled:text-slate-500" />
                                    {isCheckInLocked && <span className="text-[9px] font-bold text-rose-500 mt-1 block">Konaklayan misafir (kilitli)</span>}
                                </div>
                                <div>
                                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                                        <Calendar size={14} /> Check-out
                                    </label>
                                    <input type="date" name="checkOut" value={formData.checkOut} onChange={handleChange} min={formData.checkIn ? getNextDay(formData.checkIn) : ''} disabled={!isEditing || isReadOnly} className="w-full border border-slate-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white disabled:bg-slate-100 disabled:text-slate-500" />
                                </div>
                            </div>

                            <div>
                                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                                    <CreditCard size={14} /> Toplam Tutar (TRY)
                                </label>
                                <input type="number" step="0.01" name="totalPrice" value={formData.totalPrice} onChange={handleChange} disabled={!isEditing || isReadOnly} className="w-full border border-slate-300 rounded-lg p-2.5 text-sm font-bold text-slate-700 focus:ring-2 focus:ring-blue-500 outline-none bg-white disabled:bg-slate-100 disabled:text-slate-500" />
                            </div>
                            <div>
                                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 mb-1">
                                    <FileText size={14} /> Operasyonel Notlar
                                </label>
                                <textarea name="notes" value={formData.notes} onChange={handleChange} disabled={!isEditing || isReadOnly} rows="3" className="w-full border border-slate-300 rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white disabled:bg-slate-100 disabled:text-slate-500 resize-none custom-scrollbar" />
                            </div>

                            <div className="flex items-center justify-between pt-4 mt-2 border-t border-slate-200">
                                {formData.status === 'RESERVED' && !isEditing && (
                                    <button type="button" onClick={handleCancelReservation} disabled={isCancelling} className="flex items-center gap-1.5 text-xs font-bold text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 px-3 py-2 rounded-lg transition cursor-pointer disabled:opacity-50">
                                        {isCancelling ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />} 
                                        İptal Et
                                    </button>
                                )}
                                
                                {isEditing && (
                                    <div className="flex gap-2 w-full justify-end">
                                        <button type="button" onClick={handleCancelEdit} className="px-4 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200 rounded-lg transition cursor-pointer">
                                            Vazgeç
                                        </button>
                                        <button type="submit" disabled={updateMutation.isPending} className="flex items-center gap-1.5 px-6 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 rounded-lg transition cursor-pointer shadow-sm">
                                            {updateMutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} 
                                            Kaydet
                                        </button>
                                    </div>
                                )}
                            </div>
                        </form>
                    </div>

                    <div className="w-full md:w-1/2 p-6 bg-white overflow-y-auto custom-scrollbar flex flex-col">
                        <div className="flex justify-between items-center mb-4 border-b border-slate-100 pb-2">
                            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                                <Users size={16} className="text-blue-500"/> Odadaki Misafirler
                            </h3>
                            {!isReadOnly && (
                                <button
                                    type="button"
                                    onClick={() => setIsAddGuestOpen(true)}
                                    className="flex items-center gap-1 text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer"
                                >
                                    <UserPlus size={14} />
                                    Misafir Ekle
                                </button>
                            )}
                        </div>

                        <div className="space-y-3 flex-1">
                            {allGuests.map((g, index) => (
                                <div key={g.id || index} onDoubleClick={() => handleGuestDoubleClick(g)} className="group flex items-center justify-between p-3 border border-slate-200 rounded-xl hover:border-blue-400 hover:shadow-md hover:bg-blue-50/30 transition-all cursor-pointer bg-white relative overflow-hidden">
                                    {g.is_main && <div className="absolute top-0 left-0 w-1 h-full bg-blue-500"></div>}
                                    <div className="flex items-center gap-3">
                                        <div className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm ${g.is_main ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>
                                            {g.first_name ? g.first_name.charAt(0) : '?'}
                                        </div>
                                        <div>
                                            <p className="text-sm font-bold text-slate-800">{g.first_name} {g.last_name}</p>
                                            <div className="flex gap-2 text-[11px] font-semibold text-slate-400 mt-0.5">
                                                <span>{g.tc_no || g.passport_no || 'Kimlik Belirtilmemiş'}</span>
                                                <span>•</span>
                                                <span className={g.is_main ? 'text-blue-600' : ''}>
                                                    {g.is_main ? '1. Misafir (Ana)' : `${index + 1}. Misafir`}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <button type="button" onClick={() => handleGuestDoubleClick(g)} className="text-[11px] font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 px-2.5 py-1 rounded transition-colors cursor-pointer">
                                        Düzenle
                                    </button>
                                </div>
                            ))}
                        </div>
                        
                        <div className="mt-4 pt-4 border-t border-slate-100 text-center">
                             <p className="text-[11px] font-medium text-slate-400">
                                Kimlik bilgilerini görmek veya düzenlemek için karta çift tıklayın veya Düzenle butonuna basın.
                             </p>
                        </div>
                    </div>

                </div>
            </div>
            
            {isGuestCardOpen && selectedGuest && (
                <GuestCardModal
                    isOpen={isGuestCardOpen}
                    onClose={() => {
                        setIsGuestCardOpen(false);
                        setSelectedGuestId(null);
                    }}
                    guestData={selectedGuest}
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