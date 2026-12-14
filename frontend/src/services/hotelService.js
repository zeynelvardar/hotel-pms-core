/**
 * API abstraction layer:
 * Keeps React components from dealing directly with Axios calls and endpoint URLs;
 * it is the single contract layer between DRF and the frontend.
 *
 * SoC & DRY: when the endpoint structure or query parameter contract changes,
 * only this service file needs to be updated.
 */

import api from './api';

// DRY: for endpoints (e.g. room-types) that expect only the array data from DRF's paginated responses
const extractData = (response) => response.data.results ?? response.data;

// Strips empty, null, or whitespace-only filters so they don't pollute the URL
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
    // 2. DASHBOARD OPERATIONS BOARD ENDPOINTS (single endpoint)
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

        // Metadata (count, next, previous) is kept for infinite scroll; extractData is not used
        const response = await api.get('reservations/dashboard/', { params, signal });
        return response.data;
    },

    getDashboardCounts: async (signal) => {
        const response = await api.get('reservations/dashboard/counts/', { signal });
        return response.data;
    },

    // ==========================================
    // 3. RESERVATION ACTION ENDPOINTS (CRUD & RPC)
    // ==========================================

    createReservation: async (reservationData) => {
        const response = await api.post('reservations/', reservationData);
        return response.data;
    },

    updateReservation: async (id, reservationData) => {
        // PATCH sends only the changed fields (partial update)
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
    // 4. GUEST ENDPOINTS
    // ==========================================

    // Updates the SHARED guest PROFILE (CRM / Guests page). It MUST NOT be used for edits made
    // from within a reservation; use updateReservationMainGuest / updateReservationAccompanyingGuest instead.
    updateGuest: async (id, guestData) => {
        const response = await api.patch(`guests/${id}/`, guestData);
        return response.data;
    },

    // Updates the reservation-specific MAIN guest data (does not touch the shared profile).
    updateReservationMainGuest: async (reservationId, guestData) => {
        const response = await api.patch(`reservations/${reservationId}/guest/`, guestData);
        return response.data;
    },

    // Updates the reservation-specific ACCOMPANYING guest data (guestId = shared profile id).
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
    // 5. HOTEL SYSTEM ACTIONS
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
    // 6. AGENCY ENDPOINTS
    // ==========================================

    // Active agencies (non-paginated array). The old static 'agency-choices' endpoint was removed.
    getAgencies: async () => {
        const response = await api.get('agencies/');
        return extractData(response);
    },

    // Creates a new agency. The backend returns 400 if the name already exists.
    createAgency: async (name) => {
        const response = await api.post('agencies/', { name });
        return response.data;
    },

    // ==========================================
    // 7. REPORTING AND FORECAST ENDPOINTS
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
