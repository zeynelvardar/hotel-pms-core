/**
 * Yeni Rezervasyon Oluşturma Modal Bileşeni (NewReservationModal)
 *
 * Sorumlulukları:
 * 1. Ana misafir ve refakatçi (ek misafir) profillerini toplama (ad, kimlik, doğum tarihi,
 *    cinsiyet, e-posta, telefon).
 * 2. TCKN (Mod10) ve Pasaport algoritmik doğrulamalarını anlık yönetme.
 * 3. Tarih aralığına göre backend'den dinamik boş oda listesini çekme.
 * 4. Otel iş kurallarını (işletme kuralları, min/max tarihler, max 4 pax kısıtı) denetleme.
 * 5. Django REST Framework nested serializer mimarisine uygun payload üretip kaydetme (FLOATING DESTEKLİ).
 * 6. Fiziksel Oda seçimini RoomAssignmentModal aracılığıyla DRY prensibine uygun yapar.
 * 7. Repeat Guest: 409 guest_identity_conflict geldiğinde kullanıcıya sorar; Evet ile
 *    mevcut misafiri bağlar (guest.id) ve bir kez yeniden gönderir, Hayır ile TCKN alanına döner.
 *
 * Not: Formdaki misafir verisi (e-posta/telefon dahil) rezervasyona özel kaydedilir;
 * ortak misafir profili güncellenmez.
 */

// ============================================================================
// 1. İÇE AKTARIMLAR (IMPORTS)
// ============================================================================
import { getNextDay, maskDateInput, parseMaskedDateToISO } from '../../utils/formatters';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useCreateReservation, useRoomTypes } from '../../hooks/useHotelData';
import { validateTCKN, validatePassport } from '../../utils/validators';
import { isGuestIdentityConflict, getConflictGuest } from '../../utils/guestConflict';
import { X, CheckCircle2, XCircle, Loader2, PlusCircle, Trash2, Info, DoorOpen } from 'lucide-react';
import toast from 'react-hot-toast';
import RoomAssignmentModal from './RoomAssignmentModal';

// ============================================================================
// 2. SABİTLER, YARDIMCI VE FABRİKA (FACTORY) ŞABLONLARI
// ============================================================================
const MAIN_KEY = 'main';
const MIN_IDENTITY_LENGTH = 7;
const MAX_EXTRA_GUESTS = 3;
// Bir misafir kayda bağlıyken (guest.id) bu alanlar kayıttan gelir; elle değiştirilemez.
const LINKED_LOCKED_FIELDS = ['firstName', 'lastName'];
// Kimlik değişirse bağlı kayıt artık geçerli değildir; bağ kopartılır.
const IDENTITY_FIELDS = ['identityType', 'identityNumber'];

// Ortak input / select sınıfı (brief: h-10, rounded-lg, border-control, focus mürekkep)
const FIELD_BASE = 'w-full h-10 rounded-lg border border-control bg-surface px-3 text-sm text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500';
const FIELD_COMPACT = 'w-full h-9 rounded-lg border border-control bg-surface px-2.5 text-xs text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500';
const LABEL = 'mb-1.5 block text-xs font-medium text-ink-muted';
const SECTION_TITLE = 'mb-4 text-[11px] font-medium uppercase tracking-wider text-ink-muted';

const emptyGuest = () => ({
    id: null,               // Mevcut misafir kaydına bağlıysa backend guest.id
    firstName: '',
    lastName: '',
    identityType: 'tc',
    identityNumber: '',
    birthDate: '',
    gender: 'U',
    email: '',
    phone: ''
});

const getIdentityStatus = (identityType, identityNumber) => {
    if (!identityNumber || identityNumber.length < MIN_IDENTITY_LENGTH) return null;

    const isValid = identityType === 'tc'
        ? validateTCKN(identityNumber)
        : validatePassport(identityNumber);
    return isValid ? 'valid' : 'invalid';
};

// Kimlik alanı durum sınıfları (hata: bad ailesi; geçerli: ok ailesi; nötr: control)
const IDENTITY_INPUT_STYLES = {
    valid: 'border-ok-dot bg-ok-bg/50 focus:border-ok-dot focus:ring-ok-dot',
    invalid: 'border-bad-dot bg-bad-bg/50 focus:border-bad-dot focus:ring-bad-dot',
    idle: 'border-control focus:border-ink focus:ring-ink',
};

const IdentityStatusIcon = ({ status, size = 16 }) => {
    if (status === 'valid') return <CheckCircle2 size={size} strokeWidth={1.75} className="text-ok-dot" />;
    if (status === 'invalid') return <XCircle size={size} strokeWidth={1.75} className="text-bad-dot" />;
    return null;
};

const LinkedBadge = ({ compact = false }) => (
    <span className={`inline-flex items-center rounded-md border border-info-line bg-info-bg font-medium text-info-fg ${compact ? 'px-1.5 py-px text-[11px]' : 'px-2 py-0.5 text-xs'}`}>
        Mevcut kayda bağlı
    </span>
);

const buildGuestPayload = (guest) => {
    const identity = guest.identityNumber.trim();
    return {
        // id yalnızca Evet ile bağlanmış misafirde gönderilir; backend bu kaydı kullanır.
        ...(guest.id ? { id: guest.id } : {}),
        first_name: guest.firstName,
        last_name: guest.lastName,
        tc_no: guest.identityType === 'tc' ? (identity || null) : null,
        passport_no: guest.identityType === 'passport' ? (identity || null) : null,
        birth_date: parseMaskedDateToISO(guest.birthDate) || null,
        gender: guest.gender,
        email: guest.email?.trim() || null,
        phone: guest.phone?.trim() || null,
    };
};

// Snapshot: submit anındaki form + misafir verisinin anlık kopyası (async çakışma akışı için).
const buildReservationPayload = ({ formData, mainGuest, extraGuests }) => {
    const extraGuestsPayload = extraGuests
        .map(buildGuestPayload)
        .filter((eg) => eg.id || eg.first_name || eg.last_name || eg.tc_no || eg.passport_no);

    return {
        guest: buildGuestPayload(mainGuest),
        accompanying_guests: extraGuestsPayload,
        booked_room_type_id: formData.bookedRoomTypeId, // ZORUNLU
        room_id: formData.roomId || null,               // OPSİYONEL (FLOATING DESTEKLİ)
        agency: formData.agency,
        check_in_date: formData.checkIn,
        check_out_date: formData.checkOut,
        total_price: formData.totalPrice ? formData.totalPrice : '0.00',
        notes: formData.notes
    };
};

// Backend çakışan satırı belirtmiyor; maskeli TCKN'nin son hanelerini (***456) eşleştiriyoruz.
// Eşleşme yoksa ana misafir varsayılır.
const findConflictTarget = ({ mainGuest, extraGuests }, existing) => {
    const lastDigits = (existing.tc_no ?? existing.passport_no ?? '')
        .replace(/\*/g, '')
        .trim()
        .toUpperCase();

    const matches = (guest) =>
        Boolean(lastDigits) &&
        Boolean(guest?.identityNumber) &&
        guest.identityNumber.trim().toUpperCase().endsWith(lastDigits);

    if (matches(mainGuest)) return MAIN_KEY;
    const extraIndex = extraGuests.findIndex(matches);
    return extraIndex === -1 ? MAIN_KEY : extraIndex;
};

// Mevcut misafiri satıra bağlar. Kimlik, e-posta, telefon ve diğer alanlar kullanıcının girdiği gibi kalır.
const linkGuestToExisting = (guest, existing) => ({
    ...guest,
    id: existing.id,
    firstName: existing.first_name,
    lastName: existing.last_name,
});

const applyExistingGuest = (snapshot, target, existing) => {
    if (target === MAIN_KEY) {
        return {
            mainGuest: linkGuestToExisting(snapshot.mainGuest, existing),
            extraGuests: snapshot.extraGuests,
        };
    }
    return {
        mainGuest: snapshot.mainGuest,
        extraGuests: snapshot.extraGuests.map((eg, i) =>
            i === target ? linkGuestToExisting(eg, existing) : eg
        ),
    };
};

// Bağlı misafirde ad/soyad düzenlenmesi engellenir; kimlik değişirse bağ kopar.
const isLockedEdit = (guest, name) => Boolean(guest.id) && LINKED_LOCKED_FIELDS.includes(name);

const applyGuestChange = (guest, name, value) => {
    const next = { ...guest, [name]: value };
    if (IDENTITY_FIELDS.includes(name)) next.id = null;
    return next;
};

const warnLockedEdit = () =>
    toast('Bu misafir mevcut kayda bağlı. Ad/soyad değiştirilemez; kimliği değiştirirseniz bağ kopar.', {
        id: 'linked-guest-lock',
        icon: '⚠️',
        duration: 4000,
    });

// ============================================================================
// 3. ANA BİLEŞEN (COMPONENT)
// ============================================================================
const NewReservationModal = ({ isOpen, onClose, initialRoomId = null }) => {
    const today = new Date().toLocaleDateString('en-CA');
    const tomorrow = getNextDay(today);

    // ------------------------------------------------------------------------
    // 3.1. YEREL DURUMLAR (LOCAL STATES)
    // ------------------------------------------------------------------------
    const [formData, setFormData] = useState({
        checkIn: today,
        checkOut: tomorrow,
        bookedRoomTypeId: '',
        roomId: initialRoomId ? String(initialRoomId) : '',
        _displayRoomNumber: null,
        agency: 'DIRECT',
        totalPrice: '',
        notes: ''
    });

    const [mainGuest, setMainGuest] = useState(emptyGuest());
    const [extraGuests, setExtraGuests] = useState([]);

    const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);

    // Kimlik input'larına odak yönetimi için (key: 'main' | ek misafir index'i)
    const identityRefs = useRef({});

    // ------------------------------------------------------------------------
    // 3.2. SUNUCU İLETİŞİMİ (SERVER HOOKS)
    // ------------------------------------------------------------------------
    const { data: roomTypes, isLoading: isRoomTypesLoading } = useRoomTypes();
    const createMutation = useCreateReservation(onClose);

    // ------------------------------------------------------------------------
    // 3.3. TÜRETİLMİŞ DURUMLAR (DERIVED STATES)
    // ------------------------------------------------------------------------
    const selectedRoomTypeCode = useMemo(() => {
        if (!formData.bookedRoomTypeId || !roomTypes) return null;
        const matchedType = roomTypes.find(rt => String(rt.id) === String(formData.bookedRoomTypeId));
        return matchedType ? matchedType.code : null;
    }, [formData.bookedRoomTypeId, roomTypes]);

    const getRoomLabel = () => {
        if (formData.roomId || formData._displayRoomNumber) {
            return formData._displayRoomNumber ? `${formData._displayRoomNumber} Numaralı Oda` : "Oda Seçildi";
        }
        return "Blokajsız Beklet (Havuz)";
    };

    const mainIdentityStatus = getIdentityStatus(mainGuest.identityType, mainGuest.identityNumber);
    const extraIdentityStatuses = extraGuests.map(eg => getIdentityStatus(eg.identityType, eg.identityNumber));
    const hasInvalidIdentity = mainIdentityStatus === 'invalid' || extraIdentityStatuses.includes('invalid');

    // ------------------------------------------------------------------------
    // 3.4. YAŞAM DÖNGÜSÜ VE SENKRONİZASYON (EFFECTS)
    // ------------------------------------------------------------------------
    useEffect(() => {
        if (isOpen) {
            const currentToday = new Date().toLocaleDateString('en-CA');
            const currentTomorrow = getNextDay(currentToday);

            setFormData({
                checkIn: currentToday,
                checkOut: currentTomorrow,
                bookedRoomTypeId: '',
                roomId: initialRoomId ? String(initialRoomId) : '',
                _displayRoomNumber: null,
                agency: 'DIRECT',
                totalPrice: '',
                notes: '',
            });
            setMainGuest(emptyGuest());
            setExtraGuests([]);
            setIsRoomModalOpen(false);
        }
    }, [isOpen, initialRoomId]);

    useEffect(() => {
        if (!formData.checkIn) return;
        const expectedCheckOut = getNextDay(formData.checkIn);

        if (!formData.checkOut || formData.checkOut <= formData.checkIn) {
            setFormData(prev => ({ ...prev, checkOut: expectedCheckOut }));
        }
    }, [formData.checkIn]);

    // Oda Tipi değiştiğinde, eğer önceden seçili fiziksel oda varsa onu sıfırla (Uyumsuzluk olmaması için)
    useEffect(() => {
        if (formData.roomId && formData.bookedRoomTypeId) {
            setFormData(prev => ({ ...prev, roomId: '', _displayRoomNumber: null }));
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [formData.bookedRoomTypeId]);

    if (!isOpen) return null;

    // ------------------------------------------------------------------------
    // 3.5. REPEAT GUEST ÇAKIŞMA AKIŞI
    // ------------------------------------------------------------------------

    // Gönderimi snapshot üzerinden yapar. attempt > 1 ise tekrar 409 gelse de kullanıcıya
    // yeniden sorulmaz; döngü önlenir.
    const submitReservation = (snapshot, attempt = 1) => {
        createMutation.mutate(buildReservationPayload(snapshot), {
            onError: (error) => {
                if (!isGuestIdentityConflict(error)) return;

                if (attempt > 1) {
                    toast.error('Misafir kimlik çakışması çözümlenemedi. Lütfen misafir bilgilerini kontrol edin.');
                    return;
                }
                promptGuestConflict(getConflictGuest(error), snapshot);
            },
        });
    };

    const acceptExistingGuest = (snapshot, target, existing) => {
        const next = applyExistingGuest(snapshot, target, existing);
        setMainGuest(next.mainGuest);
        setExtraGuests(next.extraGuests);
        submitReservation({ ...snapshot, ...next }, 2);
    };

    const rejectExistingGuest = (target) => {
        identityRefs.current[target]?.focus();
    };

    const promptGuestConflict = (existing, snapshot) => {
        const target = findConflictTarget(snapshot, existing);
        const fullName = `${existing.first_name} ${existing.last_name}`;

        toast((t) => (
            <div className="flex flex-col gap-2">
                <p className="text-sm text-ink-soft">
                    Bu TC kimlik no <b className="font-semibold text-ink">{fullName}</b> adına kayıtlı. Mevcut misafir bilgileri kullanılsın mı?
                </p>
                <div className="flex justify-end gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            toast.dismiss(t.id);
                            acceptExistingGuest(snapshot, target, existing);
                        }}
                        className="inline-flex h-8 items-center justify-center rounded-lg bg-ink px-3 text-xs font-medium text-paper-50 transition duration-150 hover:bg-paper-800 cursor-pointer"
                    >
                        Evet
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            toast.dismiss(t.id);
                            rejectExistingGuest(target);
                        }}
                        className="inline-flex h-8 items-center justify-center rounded-lg border border-line-strong bg-surface px-3 text-xs font-medium text-ink transition duration-150 hover:bg-sunken cursor-pointer"
                    >
                        Hayır
                    </button>
                </div>
            </div>
        ), { duration: Infinity, id: `guest-conflict-${existing.id}` });
    };

    // ------------------------------------------------------------------------
    // 3.6. OLAY İŞLEYİCİLERİ (HANDLERS)
    // ------------------------------------------------------------------------

    const handleFormChange = (e) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
    };

    const handleMainGuestChange = (e) => {
        const { name, value } = e.target;
        if (isLockedEdit(mainGuest, name)) return warnLockedEdit();
        setMainGuest(prev => applyGuestChange(prev, name, value));
    };

    const handleMainBirthDateChange = (e) => {
        setMainGuest(prev => ({ ...prev, birthDate: maskDateInput(e.target.value) }));
    };

    const addExtraGuest = () => {
        if (extraGuests.length >= MAX_EXTRA_GUESTS) {
            toast.error("Bir odaya en fazla 4 kişi (1 Ana + 3 Ek) kaydedilebilir.");
            return;
        }
        setExtraGuests(prev => [...prev, emptyGuest()]);
    };

    const removeExtraGuest = (index) => {
        setExtraGuests(prev => prev.filter((_, i) => i !== index));
    };

    const handleExtraGuestChange = (index, e) => {
        const { name, value } = e.target;
        if (isLockedEdit(extraGuests[index], name)) return warnLockedEdit();
        setExtraGuests(prev => {
            const updated = [...prev];
            updated[index] = applyGuestChange(updated[index], name, value);
            return updated;
        });
    };

    const handleExtraBirthDateChange = (index, e) => {
        setExtraGuests(prev => {
            const updated = [...prev];
            updated[index] = { ...updated[index], birthDate: maskDateInput(e.target.value) };
            return updated;
        });
    };

    const handleRoomAssign = (newRoomId, newRoomNumber) => {
        setFormData(prev => ({
            ...prev,
            roomId: newRoomId,
            _displayRoomNumber: newRoomNumber
        }));
    };

    // ------------------------------------------------------------------------
    // 3.7. FORM GÖNDERİMİ (SUBMIT)
    // ------------------------------------------------------------------------
    const handleSubmit = (e) => {
        e.preventDefault();

        if (mainIdentityStatus === "invalid") {
            toast.error('Lütfen ana misafir için geçerli bir kimlik giriniz.');
            return;
        }

        const invalidExtraIndex = extraIdentityStatuses.indexOf('invalid');
        if (invalidExtraIndex !== -1) {
            toast.error(`Ek Misafir #${invalidExtraIndex + 1} için geçerli bir kimlik giriniz.`);
            return;
        }

        if (!formData.bookedRoomTypeId) {
            toast.error('Lütfen misafirin satın aldığı oda tipini seçiniz.');
            return;
        }

        submitReservation({ formData, mainGuest, extraGuests });
    };

    // ========================================================================
    // 4. ARAYÜZ ÇİZİMİ (JSX RENDER)
    // ========================================================================
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* MODAL ÜST BAŞLIK */}
                <div className="flex shrink-0 items-center justify-between rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <h2 className="text-lg font-semibold text-ink">Yeni Rezervasyon Oluştur</h2>
                    <button
                        type="button"
                        onClick={onClose}
                        title="Kapat"
                        className="inline-flex size-9 items-center justify-center rounded-lg text-ink-muted transition duration-150 motion-reduce:transition-none hover:bg-sunken hover:text-ink cursor-pointer"
                    >
                        <X size={18} strokeWidth={1.75} />
                    </button>
                </div>

                {/* MODAL GÖVDE ALANI */}
                <div className="custom-scrollbar overflow-y-auto px-6 py-6">
                    <form id="reservation-form" onSubmit={handleSubmit} className="space-y-8">

                        {/* BÖLÜM 1: 1. ANA MİSAFİR */}
                        <div>
                            <h3 className="mb-4 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                1. Ana Misafir (Kontrat Sahibi)
                                {mainGuest.id && <LinkedBadge />}
                            </h3>
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                <div>
                                    <label className={LABEL}>Ad</label>
                                    <input required type="text" name="firstName" value={mainGuest.firstName} onChange={handleMainGuestChange} className={FIELD_BASE} />
                                </div>
                                <div>
                                    <label className={LABEL}>Soyad</label>
                                    <input required type="text" name="lastName" value={mainGuest.lastName} onChange={handleMainGuestChange} className={FIELD_BASE} />
                                </div>
                                <div>
                                    <label className={LABEL}>Cinsiyet</label>
                                    <select name="gender" value={mainGuest.gender} onChange={handleMainGuestChange} className={FIELD_BASE}>
                                        <option value="U">Belirtilmemiş</option>
                                        <option value="M">Erkek</option>
                                        <option value="F">Kadın</option>
                                    </select>
                                </div>
                                <div>
                                    <label className={LABEL}>Kimlik Türü</label>
                                    <select name="identityType" value={mainGuest.identityType} onChange={handleMainGuestChange} className={FIELD_BASE}>
                                        <option value="tc">TC Kimlik No</option>
                                        <option value="passport">Passport No</option>
                                    </select>
                                </div>
                                <div>
                                    <label className={LABEL}>Kimlik Numarası</label>
                                    <div className="relative">
                                        <input
                                            ref={(el) => { identityRefs.current[MAIN_KEY] = el; }}
                                            type="text"
                                            name="identityNumber"
                                            value={mainGuest.identityNumber}
                                            onChange={handleMainGuestChange}
                                            maxLength={mainGuest.identityType === 'tc' ? 11 : 15}
                                            className={`${FIELD_BASE} pr-9 tabular-nums ${IDENTITY_INPUT_STYLES[mainIdentityStatus ?? 'idle']}`}
                                        />
                                        <div className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
                                            <IdentityStatusIcon status={mainIdentityStatus} />
                                        </div>
                                    </div>
                                </div>
                                <div>
                                    <label className={LABEL}>Doğum Tarihi</label>
                                    <input type="text" name="birthDate" value={mainGuest.birthDate} onChange={handleMainBirthDateChange} placeholder="GG.AA.YYYY" maxLength={10} className={`${FIELD_BASE} tabular-nums`} />
                                </div>
                                <div className="md:col-span-1">
                                    <label className={LABEL}>Telefon</label>
                                    <input type="text" name="phone" value={mainGuest.phone} onChange={handleMainGuestChange} placeholder="Örn: 05xx xxx xx xx" className={`${FIELD_BASE} tabular-nums`} />
                                </div>
                                <div className="md:col-span-2">
                                    <label className={LABEL}>E-posta</label>
                                    <input type="email" name="email" value={mainGuest.email} onChange={handleMainGuestChange} placeholder="Örn: ornek@email.com" className={FIELD_BASE} />
                                </div>
                            </div>
                        </div>

                        {/* BÖLÜM 2: EK MİSAFİRLER */}
                        {extraGuests.length > 0 && (
                            <div>
                                <h3 className="mb-3 border-b border-line pb-2 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                                    Ek Misafirler ({extraGuests.length})
                                </h3>
                                <div className="space-y-4">
                                    {extraGuests.map((eg, index) => (
                                        <div key={index} className="relative grid grid-cols-1 gap-3 rounded-xl border border-line bg-canvas p-4 md:grid-cols-6">
                                            <button
                                                type="button"
                                                onClick={() => removeExtraGuest(index)}
                                                className="absolute -right-2 -top-2 inline-flex size-7 items-center justify-center rounded-full border border-line-strong bg-surface text-ink-muted shadow-card transition duration-150 motion-reduce:transition-none hover:bg-bad-bg hover:text-bad-fg cursor-pointer"
                                                title="Ek Misafiri Kaldır"
                                            >
                                                <Trash2 size={13} strokeWidth={1.75} />
                                            </button>
                                            {eg.id && (
                                                <div className="-mt-1 md:col-span-6">
                                                    <LinkedBadge compact />
                                                </div>
                                            )}
                                            <div className="md:col-span-2"><input type="text" name="firstName" value={eg.firstName} onChange={(e) => handleExtraGuestChange(index, e)} placeholder="Ad" className={FIELD_COMPACT} /></div>
                                            <div className="md:col-span-2"><input type="text" name="lastName" value={eg.lastName} onChange={(e) => handleExtraGuestChange(index, e)} placeholder="Soyad" className={FIELD_COMPACT} /></div>
                                            <div className="flex gap-2 md:col-span-2">
                                                <select name="gender" value={eg.gender} onChange={(e) => handleExtraGuestChange(index, e)} className={`${FIELD_COMPACT} w-1/2`}>
                                                    <option value="U">Cinsiyet</option><option value="M">Erkek</option><option value="F">Kadın</option>
                                                </select>
                                                <input type="text" name="birthDate" value={eg.birthDate} onChange={(e) => handleExtraBirthDateChange(index, e)} placeholder="D.Tarihi (GG.AA.YYYY)" maxLength={10} className={`${FIELD_COMPACT} w-1/2 tabular-nums`} />
                                            </div>
                                            <div className="flex gap-2 md:col-span-6">
                                                <select name="identityType" value={eg.identityType} onChange={(e) => handleExtraGuestChange(index, e)} className={`${FIELD_COMPACT} w-1/4`}>
                                                    <option value="tc">TC</option><option value="passport">Pasaport</option>
                                                </select>
                                                <div className="relative w-3/4">
                                                    <input
                                                        ref={(el) => { identityRefs.current[index] = el; }}
                                                        type="text"
                                                        name="identityNumber"
                                                        value={eg.identityNumber}
                                                        onChange={(e) => handleExtraGuestChange(index, e)}
                                                        placeholder="Kimlik/Passport No"
                                                        maxLength={eg.identityType === 'tc' ? 11 : 15}
                                                        className={`${FIELD_COMPACT} pr-8 tabular-nums ${IDENTITY_INPUT_STYLES[extraIdentityStatuses[index] ?? 'idle']}`}
                                                    />
                                                    <div className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center">
                                                        <IdentityStatusIcon status={extraIdentityStatuses[index]} size={14} />
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="md:col-span-3"><input type="text" name="phone" value={eg.phone} onChange={(e) => handleExtraGuestChange(index, e)} placeholder="Telefon" className={`${FIELD_COMPACT} tabular-nums`} /></div>
                                            <div className="md:col-span-3"><input type="email" name="email" value={eg.email} onChange={(e) => handleExtraGuestChange(index, e)} placeholder="E-posta" className={FIELD_COMPACT} /></div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div>
                            <button
                                type="button"
                                onClick={addExtraGuest}
                                disabled={extraGuests.length >= MAX_EXTRA_GUESTS}
                                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken disabled:cursor-not-allowed disabled:border-transparent disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer"
                            >
                                <PlusCircle size={15} strokeWidth={1.75} /> Opsiyonel Ek Misafir Ekle
                            </button>
                        </div>
                        <hr className="border-line" />

                        {/* BÖLÜM 3: ODA TİPİ, FİZİKSEL ODA VE KONAKLAMA BİLGİLERİ */}
                        <div>
                            <h3 className={SECTION_TITLE}>Konaklama Bilgileri</h3>
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">

                                <div className="md:col-span-1">
                                    <label className={LABEL}>Acenta / Kanal</label>
                                    <select name="agency" value={formData.agency} onChange={handleFormChange} className={FIELD_BASE}>
                                        <option value="DIRECT">Münferit (Walk-in)</option>
                                        <option value="BOOKING">Booking.com</option>
                                        <option value="EXPEDIA">Expedia</option>
                                        <option value="ETS">ETS Tur</option>
                                        <option value="JOLLY">Jolly Tur</option>
                                        <option value="TATILBUDUR">TatilBudur</option>
                                        <option value="ODAMAX">Odamax</option>
                                        <option value="CORAL">Coral Travel</option>
                                        <option value="ANEX">Anex Tour</option>
                                        <option value="CORPORATE">Kurumsal Şirket</option>
                                    </select>
                                </div>

                                <div className="md:col-span-1">
                                    <label className={LABEL}>Check-in</label>
                                    <input required type="date" name="checkIn" value={formData.checkIn} onChange={handleFormChange} min={today} className={`${FIELD_BASE} tabular-nums`} />
                                </div>
                                <div className="md:col-span-1">
                                    <label className={LABEL}>Check-out</label>
                                    <input required type="date" name="checkOut" value={formData.checkOut} onChange={handleFormChange} min={formData.checkIn ? getNextDay(formData.checkIn) : today} className={`${FIELD_BASE} tabular-nums`} />
                                </div>

                                <div className="md:col-span-1">
                                    <label className={LABEL}>Tutar (TRY)</label>
                                    <input type="number" step="0.01" name="totalPrice" value={formData.totalPrice} onChange={handleFormChange} placeholder="0.00" className={`${FIELD_BASE} text-right font-medium tabular-nums`} />
                                </div>

                                {/* ODA TİPİ SEÇİMİ (ZORUNLU) */}
                                <div className="md:col-span-2">
                                    <label className={`${LABEL} flex items-center justify-between`}>
                                        <span>Satın Alınan Oda Tipi</span>
                                        {isRoomTypesLoading && <Loader2 size={12} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none text-ink-faint" />}
                                    </label>
                                    <select
                                        required
                                        name="bookedRoomTypeId"
                                        value={formData.bookedRoomTypeId}
                                        onChange={handleFormChange}
                                        disabled={isRoomTypesLoading || !roomTypes?.length}
                                        className={FIELD_BASE}
                                    >
                                        <option value="">Oda Tipi Seçiniz...</option>
                                        {roomTypes?.map(rt => (
                                            <option key={rt.id} value={rt.id}>
                                                {rt.name} ({rt.code})
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                {/* FİZİKSEL ODA SEÇİMİ */}
                                <div className="md:col-span-2">
                                    <label className={LABEL}>
                                        Fiziksel Oda (Opsiyonel / Blokaj)
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => setIsRoomModalOpen(true)}
                                        disabled={!formData.bookedRoomTypeId}
                                        title={!formData.bookedRoomTypeId ? "Oda seçimi için önce Oda Tipini belirlemelisiniz" : "Oda Seçim Ekranını Aç"}
                                        className={`flex h-10 w-full items-center justify-between rounded-lg border px-3 text-sm outline-none transition duration-150 motion-reduce:transition-none
                                            ${!formData.bookedRoomTypeId
                                                ? 'cursor-not-allowed border-line bg-paper-100 text-paper-500'
                                                : formData.roomId
                                                    ? 'cursor-pointer border-ink bg-surface font-medium text-ink ring-1 ring-ink hover:bg-sunken'
                                                    : 'cursor-pointer border-control bg-surface text-ink-soft hover:bg-sunken'
                                            }`}
                                    >
                                        <span className="flex items-center gap-2">
                                            <DoorOpen size={15} strokeWidth={1.75} className={formData.roomId ? 'text-ink' : 'text-ink-muted'} />
                                            {getRoomLabel()}
                                        </span>
                                        <span className="rounded-md border border-line-strong bg-sunken px-2 py-0.5 text-xs font-medium text-ink-soft">
                                            Seç / Değiştir
                                        </span>
                                    </button>
                                </div>

                                {/* Bilgi Kutusu (nötr callout: bilgi bildirimi, uyarı değil) */}
                                <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-3 md:col-span-4">
                                    <Info size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-ink-muted" />
                                    <p className="text-xs leading-relaxed text-ink-soft">
                                        Fiziksel oda seçmek zorunlu değildir. İstenilen "Oda Tipi"ni belirleyerek rezervasyonu
                                        <strong className="font-medium text-ink"> blokajsız (havuzda)</strong> açabilirsiniz. Fiziksel odayı daha sonra atayabilirsiniz.
                                    </p>
                                </div>

                                <div className="md:col-span-4">
                                    <label className={LABEL}>Notlar</label>
                                    <input type="text" name="notes" value={formData.notes} onChange={handleFormChange} placeholder="Özel istekler, geç giriş, balayı paketi vb." className={FIELD_BASE} />
                                </div>
                            </div>
                        </div>
                    </form>
                </div>

                {/* MODAL ALT PANEL (FOOTER) */}
                <div className="flex shrink-0 items-center justify-end gap-3 rounded-b-2xl border-t border-line bg-canvas px-6 py-4">
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer"
                    >
                        İptal
                    </button>
                    <button
                        form="reservation-form"
                        type="submit"
                        disabled={createMutation.isPending || hasInvalidIdentity || !formData.bookedRoomTypeId}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer"
                    >
                        {createMutation.isPending ? <Loader2 size={15} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> : <CheckCircle2 size={15} strokeWidth={1.75} />}
                        Kaydet
                    </button>
                </div>

                {/* ORTAK ROOM ASSIGNMENT MODAL ENTEGRASYONU */}
                {isRoomModalOpen && (
                    <RoomAssignmentModal
                        isOpen={isRoomModalOpen}
                        onClose={() => setIsRoomModalOpen(false)}
                        onAssign={handleRoomAssign}
                        checkIn={formData.checkIn}
                        checkOut={formData.checkOut}
                        currentRoomId={formData.roomId}
                        reservationStatus="RESERVED"
                        bookedRoomTypeCode={selectedRoomTypeCode}
                    />
                )}

            </div>
        </div>
    );
};

export default NewReservationModal;
