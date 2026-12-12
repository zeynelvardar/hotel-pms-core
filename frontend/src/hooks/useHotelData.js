/**
- useHotelData.js:
- hotelService.js ile arayüz bileşenleri (Dashboard, RoomRack, Forecast) arasındaki
- TanStack Query v5 önbellek, sonsuz kaydırma (infinite scroll) ve mutasyon katmanıdır.
 */

import {
    useQuery,
    useInfiniteQuery,
    useMutation,
    useQueryClient,
    keepPreviousData,
} from '@tanstack/react-query';
import { hotelService } from '../services/hotelService';
import { isGuestIdentityConflict } from '../utils/guestConflict';
import toast from 'react-hot-toast';

// ==========================================
// 0. YARDIMCI FONKSİYONLAR (DRY PARSER & CACHE HELPERS)
// ==========================================

const FIELD_LABELS = {
    check_in_date: 'Check-in Tarihi',
    check_out_date: 'Check-out Tarihi',
    room_id: 'Oda Blokajı',
    booked_room_type_id: 'Oda Tipi',
    guest: 'Misafir Bilgileri',
    tc_no: 'TC Kimlik No',
    passport_no: 'Pasaport No',
    birth_date: 'Doğum Tarihi',
    email: 'E-posta',
    phone: 'Telefon',
    total_price: 'Toplam Tutar',
    status: 'Rezervasyon Statüsü',
    agency: 'Acenta',
    name: 'Acenta Adı',
};

// Hata verisi ne şekilde gelirse gelsin (metin, liste, nesne, iç içe nesne)
// içindeki tüm mesajları düz bir listeye çevirir.
const collectMessages = (value, label = null) => {
    // Metin ise: mesajın kendisi. Etiket varsa başına eklenir.
    if (typeof value === 'string') {
        return [label ? `${label}: ${value}` : value];
    }
    // Liste ise: her elemanı tek tek aynı fonksiyondan geçir ve sonuçları birleştir.
    if (Array.isArray(value)) {
        return value.flatMap((item) => collectMessages(item, label));
    }
    // Nesne ise: her alanı gez. Alanın etiketi varsa onu kullan, yoksa dıştaki etiketi koru.
    if (value && typeof value === 'object') {
        return Object.entries(value).flatMap(([field, nested]) =>
            collectMessages(nested, FIELD_LABELS[field] ?? label)
        );
    }
    // Sayı, null, undefined gibi şeylerden mesaj çıkmaz.
    return [];
};


const extractApiErrorMessage = (error, fallbackMessage = 'İşlem sırasında bir hata oluştu.') => {
    // Sunucudan cevap gelmediyse: istek gitti ama cevap yoksa bağlantı sorunudur.
    if (!error?.response) {
        return error?.request
            ? 'Sunucuya ulaşılamadı. Lütfen bağlantınızı kontrol edin.'
            : fallbackMessage;
    }

    const data = error.response.data;

    // Django çökünce bazen JSON yerine koca bir HTML sayfası döner. Onu ekrana basma.
    if (typeof data === 'string' && data.trim().startsWith('<')) {
        return fallbackMessage;
    }

    const source = data?.errors ?? data;
    const messages = collectMessages(source).filter(Boolean);
    if (messages.length > 0) return messages.join(' • ');

    // "errors" içinden mesaj çıkmadıysa handler'ın genel mesajını kullan.
    if (typeof data?.message === 'string') return data.message;

    return fallbackMessage;
};

// Aynı anlama gelen filtre nesnelerinin (örn: boş alan veya kenar boşluğu farkı)
// tek bir TanStack Query cache anahtarına düşmesini sağlar
const normalizeFilters = (filters = {}) => {
    const normalized = {};
    Object.keys(filters)
        .sort()
        .forEach((key) => {
            const rawValue = filters[key];
            if (rawValue === null || rawValue === undefined) return;
            const cleaned = typeof rawValue === 'string' ? rawValue.trim() : rawValue;
            if (cleaned !== '') {
                normalized[key] = cleaned;
            }
        });
    return normalized;
};

// DRF pagination 'next' URL'inden sonraki sayfa numarasını hem mutlak hem göreli URL'de güvenli çıkarır
const extractNextPageParam = (lastPage) => {
    if (!lastPage?.next) return undefined;

    try {
        const baseOrigin =
            typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
        const nextUrl = new URL(lastPage.next, baseOrigin);
        const nextPage = Number(nextUrl.searchParams.get('page'));
        return Number.isInteger(nextPage) && nextPage > 1 ? nextPage : undefined;
    } catch {
        return undefined;
    }
};

// ==========================================
// 1. ODA & RACK HOOK'LARI
// ==========================================

export const useRoomRack = () => {
    return useQuery({
        queryKey: ['roomRack'],
        queryFn: hotelService.getRoomRack,
        refetchInterval: 1000 * 60,
    });
};

export const useAvailableRooms = (checkIn, checkOut) => {
    const isDateRangeValid = Boolean(checkIn && checkOut && new Date(checkOut) > new Date(checkIn));

    return useQuery({
        queryKey: ['availableRooms', checkIn, checkOut],
        queryFn: () => hotelService.getAvailableRooms(checkIn, checkOut),
        enabled: isDateRangeValid,
        staleTime: 1000 * 30,
    });
};

export const useChangeRoomStatus = () => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ roomId, status }) => hotelService.changeRoomStatus(roomId, status),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Oda statüsü başarıyla güncellendi.');
        },
        onError: (error) => {
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Oda statüsü güncellenemedi.'));
        },
    });
};

export const useRoomTypes = () => {
    return useQuery({
        queryKey: ['roomTypes'],
        queryFn: hotelService.getRoomTypes,
        staleTime: 1000 * 60 * 60 * 24,
    });
};

// ==========================================
// 2. DASHBOARD (OPERASYON PANOSU) HOOK'LARI
// ==========================================

export const useDashboardReservations = ({
    tab = 'arrivals',
    filters = {},
    ordering = '',
    pageSize = 100,
} = {}) => {
    const normalizedFilters = normalizeFilters(filters);
    const normalizedOrdering = typeof ordering === 'string' ? ordering.trim() : '';

    return useInfiniteQuery({
        queryKey: ['dashboard', 'list', tab, normalizedFilters, normalizedOrdering || 'default', pageSize],
        queryFn: ({ pageParam, signal }) =>
            hotelService.getDashboardReservations(
                {
                    tab,
                    page: pageParam,
                    pageSize,
                    ordering: normalizedOrdering,
                    ...normalizedFilters,
                },
                signal
            ),
        initialPageParam: 1,
        getNextPageParam: extractNextPageParam,
        enabled: Boolean(tab),
        staleTime: 1000 * 30,
        gcTime: 0,
        // Filtre, sıralama veya sekme değişirken tablonun boşalıp sıçramasını önler
        placeholderData: keepPreviousData,
    });
};

export const useDashboardCounts = () => {
    return useQuery({
        queryKey: ['dashboard', 'counts'],
        queryFn: ({ signal }) => hotelService.getDashboardCounts(signal),
        staleTime: 1000 * 30,
        // Birden fazla resepsiyon istasyonu aynı anda çalışırken sayaçların güncel kalması için
        refetchInterval: 1000 * 60,
    });
};

// ==========================================
// 2.1 ACENTA (AGENCY) HOOK'LARI
// ==========================================

// Aktif acentalar (dinamik liste). Yeni acenta eklenince önbellek yenilenir.
export const useAgencies = () => {
    return useQuery({
        queryKey: ['agencies'],
        queryFn: hotelService.getAgencies,
        staleTime: 1000 * 60 * 60,
    });
};

// Yeni acenta oluşturur. Başarıda oluşan kaydın (id, name) callback'e iletilir;
// böylece çağıran form yeni acentayı otomatik seçebilir.
export const useCreateAgency = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (name) => hotelService.createAgency(name),
        onSuccess: (createdAgency) => {
            queryClient.invalidateQueries({ queryKey: ['agencies'] });
            toast.success(`"${createdAgency.name}" acentası eklendi.`);
            if (onSuccessCallBack) onSuccessCallBack(createdAgency);
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Acenta eklenemedi.'));
        },
    });
};

export const useReservationDetail = (id, enabled = true) => {
    return useQuery({
        queryKey: ['dashboard', 'reservation', id],
        queryFn: ({ signal }) => hotelService.getReservation(id, signal),
        enabled: Boolean(id) && enabled,
        staleTime: 0,
    });
};

// ==========================================
// 3. REZERVASYON AKSİYON HOOK'LARI (Yazma/Değiştirme)
// ==========================================

export const useCreateReservation = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: hotelService.createReservation,
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success("Rezervasyon başarıyla oluşturuldu.")
            if (data?.guest_matched || data?.accompanying_guests_matched) {
                 toast(
                     'Bu TC Kimlik no ile kayıtlı misafir daha önce konaklamış. Önceki bilgiler yeni rezervasyona aktarıldı.',
                     { duration: 5000 }
                 );
             }
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // Kimlik çakışması modal tarafında kullanıcıya sorulur; genel hata toast'ı gösterilmez.
            if (isGuestIdentityConflict(error)) return;

            const errorMsg = extractApiErrorMessage(
                error,
                'Kayıt sırasında beklenmeyen bir doğrulama hatası oluştu.'
            );
            toast.error(`Kayıt Başarısız: ${errorMsg}`, { duration: 5000 });
        },
    });
};

export const useUpdateReservation = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ id, data }) => hotelService.updateReservation(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Rezervasyon güncellendi.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            const errorMsg = extractApiErrorMessage(error, 'Rezervasyon güncellenemedi.');
            toast.error(`Güncelleme Başarısız: ${errorMsg}`, { duration: 5000 });
        },
    });
};

export const useReservationAction = () => {
    const queryClient = useQueryClient();

    const checkInMutation = useMutation({
        mutationFn: (id) => hotelService.checkInReservation(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            toast.success('Misafir girişi (Check-in) başarıyla tamamlandı!');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Check-in işlemi gerçekleştirilemedi.'));
        },
    });

    const checkOutMutation = useMutation({
        mutationFn: (id) => hotelService.checkOutReservation(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Misafirin çıkışı (Check-out) başarıyla tamamlandı!');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Check-out işlemi gerçekleştirilemedi.'));
        },
    });

    const cancelMutation = useMutation({
        mutationFn: (id) => hotelService.cancelReservation(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Rezervasyon iptal edildi.');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'İptal işlemi başarısız.'));
        },
    });

    return {
        checkIn: checkInMutation.mutate,
        isCheckingIn: checkInMutation.isPending,
        checkOut: checkOutMutation.mutate,
        isCheckingOut: checkOutMutation.isPending,
        cancelRes: cancelMutation.mutate,
        isCancelling: cancelMutation.isPending,
    };
};

// ==========================================
// 4. MİSAFİR KARTI HOOK'LARI
// ==========================================

// Ortak misafir PROFİLİNİ günceller (CRM / Misafirler sayfası). Rezervasyon içinden
// açılan misafir kartında KULLANILMAMALIDIR: bkz. useUpdateReservationGuest.
export const useUpdateGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ id, data }) => hotelService.updateGuest(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Misafir bilgileri güncellendi.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 kimlik çakışması ilgili arayüzde yönetilir; çift toast çıkmasını engeller.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Misafir bilgileri güncellenemedi.'));
        },
    });
};

// Rezervasyona özel misafir düzenleme: yalnızca ilgili rezervasyonun snapshot'ını değiştirir.
// Değişken: { reservationId, guestId, isMain, data }
export const useUpdateReservationGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ reservationId, guestId, isMain, data }) =>
            isMain
                ? hotelService.updateReservationMainGuest(reservationId, data)
                : hotelService.updateReservationAccompanyingGuest(reservationId, guestId, data),
        onSuccess: () => {
            // ['dashboard'] ön eki liste, sayaçlar ve ['dashboard','reservation',id] detayını yeniler.
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Misafir bilgileri bu rezervasyon için güncellendi.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 kimlik çakışması ilgili arayüzde yönetilir; çift toast çıkmasını engeller.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Misafir bilgileri güncellenemedi.'));
        },
    });
};

export const useAddAccompanyingGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ reservationId, data }) => hotelService.addAccompanyingGuest(reservationId, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Ek misafir başarıyla eklendi.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 kimlik çakışması ilgili arayüzde yönetilir; çift toast çıkmasını engeller.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Ek misafir eklenemedi.'));
        },
    });
};

// ==========================================
// 5. SİSTEM GÜNÜ & NIGHT AUDIT HOOK'U
// ==========================================

export const useSystemDate = () => {
    return useQuery({
        queryKey: ['systemDate'],
        queryFn: hotelService.getSystemDate,
        staleTime: 1000 * 60 * 5,
    });
};

export const useNightAudit = () => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: hotelService.triggerNightAudit,
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            queryClient.invalidateQueries({ queryKey: ['systemDate'] });
            // Sistem günü ilerleyip toplu No-Show işlendiği için Forecast yalnızca burada anlık yenilenir
            queryClient.invalidateQueries({ queryKey: ['forecast'] });

            toast.success(
                `Gün Sonu Başarılı! Yeni Sistem Günü: ${new Date(
                    data.new_system_date
                ).toLocaleDateString('tr-TR')}\n(${
                    data.no_shows_processed
                } adet gelmeyen misafir No-Show yapıldı.)`,
                { duration: 5000 }
            );
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Gün sonu işlemi (Night Audit) başlatılamadı.'));
        },
    });
};

// ==========================================
// 6. RAPORLAMA VE FORECAST HOOK'LARI
// ==========================================

export const useOccupancyForecast = (startDate, endDate, roomTypeId = '') => {
    const hasBothDates = Boolean(startDate && endDate);
    const hasNoDates = !startDate && !endDate;
    // ISO (YYYY-MM-DD) formatı saat dilimi kayması olmadan doğrudan karşılaştırılabilir
    const isDateRangeValid = hasNoDates || (hasBothDates && startDate <= endDate);

    return useQuery({
        queryKey: ['forecast', startDate || 'default', endDate || 'default', roomTypeId || 'all'],
        queryFn: ({ signal }) =>
            hotelService.getOccupancyForecast({ startDate, endDate, roomTypeId }, signal),
        enabled: isDateRangeValid,
        // Analitik ekran: yalnızca açıkken 5 dakikada bir arka planda sessizce güncellenir
        staleTime: 1000 * 60 * 5,
        refetchInterval: 1000 * 60 * 5,
        placeholderData: keepPreviousData,
    });
};
