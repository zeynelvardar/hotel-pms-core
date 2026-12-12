/**
 * API Soyutlama (Abstraction) Katmanı:
 * React bileşenlerinin doğrudan Axios çağrıları ve endpoint URL'leriyle
 * uğraşmasını engeller; DRF ile frontend arasında tek sözleşme katmanıdır.
 *
 * SoC & DRY: Endpoint yapısı veya query parametre sözleşmesi değiştiğinde
 * yalnızca bu servis dosyasını güncellemek yeterlidir.
 */

import api from './api';

// DRY: DRF'in sayfalanmış yanıtlarından yalnızca dizi verisini bekleyen uçlar (örn: room-types) için
const extractData = (response) => response.data.results ?? response.data;

// Boş, null veya yalnızca boşluk içeren filtreleri URL kirliliği yaratmadan temizler
const buildCleanParams = (rawParams = {}) => {
    const cleaned = {};
    for (const [key, value] of Object.entries(rawParams)) {
        if (value === null || value === undefined) continue;
        const normalized = typeof value === 'string' ? value.trim() : value;
        if (normalized !== '') {
            cleaned[key] = normalized;
        }
    }
    return cleaned;
};

export const hotelService = {
    // ==========================================
    // 1. ODA VE RACK OPERASYONLARI
    // ==========================================

    getRoomRack: async () => {
        const response = await api.get('rooms/rack/');
        return response.data;
    },

    getAvailableRooms: async (checkIn, checkOut) => {
        const response = await api.get('rooms/available/', {
            params: { check_in: checkIn, check_out: checkOut },
        });
        return response.data;
    },

    changeRoomStatus: async (roomId, status) => {
        const response = await api.patch(`rooms/${roomId}/change-status/`, { status });
        return response.data;
    },

    getRoomTypes: async () => {
        const response = await api.get('room-types/');
        return extractData(response);
    },

    // ==========================================
    // 2. DASHBOARD OPERASYON PANOSU UÇLARI (Tekil Endpoint)
    // ==========================================

    getDashboardReservations: async (
        { tab, page = 1, pageSize = 100, ordering, ...filters } = {},
        signal
    ) => {
        const params = buildCleanParams({
            tab,
            page,
            page_size: pageSize,
            ordering,
            ...filters,
        });

        // Infinite scroll için metadata (count, next, previous) korunur; extractData kullanılmaz
        const response = await api.get('reservations/dashboard/', { params, signal });
        return response.data;
    },

    getDashboardCounts: async (signal) => {
        const response = await api.get('reservations/dashboard/counts/', { signal });
        return response.data;
    },

    // ==========================================
    // 3. REZERVASYON AKSİYON UÇLARI (CRUD & RPC)
    // ==========================================

    createReservation: async (reservationData) => {
        const response = await api.post('reservations/', reservationData);
        return response.data;
    },

    updateReservation: async (id, reservationData) => {
        // PATCH ile yalnızca değişen alanlar gönderilir (kısmi güncelleme)
        const response = await api.patch(`reservations/${id}/`, reservationData);
        return response.data;
    },

    checkInReservation: async (reservationId) => {
        const response = await api.post(`reservations/${reservationId}/check-in/`);
        return response.data;
    },

    checkOutReservation: async (reservationId) => {
        const response = await api.post(`reservations/${reservationId}/check-out/`);
        return response.data;
    },

    cancelReservation: async (reservationId) => {
        const response = await api.post(`reservations/${reservationId}/cancel/`);
        return response.data;
    },

    // ==========================================
    // 4. MİSAFİR UÇLARI
    // ==========================================

    // Ortak misafir PROFİLİNİ günceller (CRM / Misafirler sayfası). Rezervasyon içinden
    // yapılan düzenlemelerde KULLANILMAMALIDIR; bunun yerine updateReservationGuest kullanılır.
    updateGuest: async (id, guestData) => {
        const response = await api.patch(`guests/${id}/`, guestData);
        return response.data;
    },

    // Rezervasyona özel ANA misafir verisini günceller (ortak profile dokunmaz).
    updateReservationMainGuest: async (reservationId, guestData) => {
        const response = await api.patch(`reservations/${reservationId}/guest/`, guestData);
        return response.data;
    },

    // Rezervasyona özel EK misafir verisini günceller (guestId = ortak profil id'si).
    updateReservationAccompanyingGuest: async (reservationId, guestId, guestData) => {
        const response = await api.patch(
            `reservations/${reservationId}/accompanying-guests/${guestId}/`,
            guestData
        );
        return response.data;
    },

    getReservation: async (id, signal) => {
        const { data } = await api.get(`/reservations/${id}/`, { signal });
        return data;
    },

    addAccompanyingGuest: async (reservationId, data) => {
        const response = await api.post(`reservations/${reservationId}/accompanying-guests/`, data);
        return response.data;
    },

    // ==========================================
    // 5. OTEL SİSTEM AKSİYONLARI
    // ==========================================

    getSystemDate: async () => {
        const response = await api.get('reservations/system-date/');
        return response.data.system_date;
    },

    triggerNightAudit: async () => {
        const response = await api.post('reservations/night-audit/');
        return response.data;
    },

    // ==========================================
    // 6. ACENTA (AGENCY) UÇLARI
    // ==========================================

    // Aktif acentalar (sayfalamasız dizi). Eski sabit 'agency-choices' ucu kaldırıldı.
    getAgencies: async () => {
        const response = await api.get('agencies/');
        return extractData(response);
    },

    // Yeni acenta oluşturur. Aynı isim varsa backend 400 döner.
    createAgency: async (name) => {
        const response = await api.post('agencies/', { name });
        return response.data;
    },

    // ==========================================
    // 7. RAPORLAMA VE FORECAST UÇLARI
    // ==========================================

    getOccupancyForecast: async ({ startDate, endDate, roomTypeId } = {}, signal) => {
        const params = buildCleanParams({
            start_date: startDate,
            end_date: endDate,
            room_type_id: roomTypeId,
        });

        const response = await api.get('reservations/forecast/', { params, signal });
        return response.data;
    },
};
