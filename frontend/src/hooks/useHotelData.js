/**
- useHotelData.js:
- The TanStack Query v5 caching, infinite scroll, and mutation layer between
- hotelService.js and the UI components (Dashboard, RoomRack, Forecast).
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
// 0. HELPER FUNCTIONS (DRY PARSER & CACHE HELPERS)
// ==========================================

const FIELD_LABELS = {
    check_in_date: 'Check-in Date',
    check_out_date: 'Check-out Date',
    room_id: 'Room Block',
    booked_room_type_id: 'Room Type',
    guest: 'Guest Details',
    tc_no: 'National ID No',
    passport_no: 'Passport No',
    birth_date: 'Date of Birth',
    email: 'Email',
    phone: 'Phone',
    total_price: 'Total Amount',
    status: 'Reservation Status',
    agency: 'Agency',
    name: 'Agency Name',
};

// Collects all messages from error data, however it arrives (text, list, object, nested object),
// into a flat list.
const collectMessages = (value, label = null) => {
    // Text: the message itself. If a label exists, it is prepended.
    if (typeof value === 'string') {
        return [label ? `${label}: ${value}` : value];
    }
    // List: pass each item through the same function and merge the results.
    if (Array.isArray(value)) {
        return value.flatMap((item) => collectMessages(item, label));
    }
    // Object: walk each field. Use the field's own label if it has one, otherwise keep the outer label.
    if (value && typeof value === 'object') {
        return Object.entries(value).flatMap(([field, nested]) =>
            collectMessages(nested, FIELD_LABELS[field] ?? label)
        );
    }
    // Numbers, null, undefined, etc. produce no messages.
    return [];
};


const extractApiErrorMessage = (error, fallbackMessage = 'An error occurred while processing the request.') => {
    // No response from the server: the request was sent but nothing came back, so it's a connection issue.
    if (!error?.response) {
        return error?.request
            ? 'Could not reach the server. Please check your connection.'
            : fallbackMessage;
    }

    const data = error.response.data;

    // When Django crashes it sometimes returns a full HTML page instead of JSON. Don't display that.
    if (typeof data === 'string' && data.trim().startsWith('<')) {
        return fallbackMessage;
    }

    const source = data?.errors ?? data;
    const messages = collectMessages(source).filter(Boolean);
    if (messages.length > 0) return messages.join(' • ');

    // If no message could be extracted from "errors", use the handler's generic message.
    if (typeof data?.message === 'string') return data.message;

    return fallbackMessage;
};

// Ensures equivalent filter objects (e.g. differing only by an empty field or surrounding whitespace)
// map to a single TanStack Query cache key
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

// Safely extracts the next page number from DRF's 'next' pagination URL, whether absolute or relative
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
// 1. ROOM & RACK HOOKS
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
            toast.success('Room status updated successfully.');
        },
        onError: (error) => {
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Failed to update room status.'));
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
// 2. DASHBOARD (OPERATIONS BOARD) HOOKS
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
        // Prevents the table from blanking out and jumping when the filter, sort, or tab changes
        placeholderData: keepPreviousData,
    });
};

export const useDashboardCounts = () => {
    return useQuery({
        queryKey: ['dashboard', 'counts'],
        queryFn: ({ signal }) => hotelService.getDashboardCounts(signal),
        staleTime: 1000 * 30,
        // Keeps the counters current when multiple front desk stations are working at the same time
        refetchInterval: 1000 * 60,
    });
};

// ==========================================
// 2.1 AGENCY HOOKS
// ==========================================

// Active agencies (dynamic list). The cache is refreshed when a new agency is added.
export const useAgencies = () => {
    return useQuery({
        queryKey: ['agencies'],
        queryFn: hotelService.getAgencies,
        staleTime: 1000 * 60 * 60,
    });
};

// Creates a new agency. On success, the created record (id, name) is passed to the callback
// so the calling form can automatically select the new agency.
export const useCreateAgency = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (name) => hotelService.createAgency(name),
        onSuccess: (createdAgency) => {
            queryClient.invalidateQueries({ queryKey: ['agencies'] });
            toast.success(`Agency "${createdAgency.name}" added.`);
            if (onSuccessCallBack) onSuccessCallBack(createdAgency);
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Failed to add agency.'));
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
// 3. RESERVATION ACTION HOOKS (Create/Update)
// ==========================================

export const useCreateReservation = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: hotelService.createReservation,
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success("Reservation created successfully.")
            if (data?.guest_matched || data?.accompanying_guests_matched) {
                 toast(
                     'A guest with this National ID No has stayed before. Previous details were carried over to the new reservation.',
                     { duration: 5000 }
                 );
             }
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // Identity conflicts are handled by the modal, which asks the user; no generic error toast is shown.
            if (isGuestIdentityConflict(error)) return;

            const errorMsg = extractApiErrorMessage(
                error,
                'An unexpected validation error occurred while saving.'
            );
            toast.error(`Save failed: ${errorMsg}`, { duration: 5000 });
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
            toast.success('Reservation updated.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            const errorMsg = extractApiErrorMessage(error, 'Failed to update reservation.');
            toast.error(`Update failed: ${errorMsg}`, { duration: 5000 });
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
            toast.success('Guest check-in completed successfully!');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Check-in could not be completed.'));
        },
    });

    const checkOutMutation = useMutation({
        mutationFn: (id) => hotelService.checkOutReservation(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Guest check-out completed successfully!');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Check-out could not be completed.'));
        },
    });

    const cancelMutation = useMutation({
        mutationFn: (id) => hotelService.cancelReservation(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            queryClient.invalidateQueries({ queryKey: ['roomRack'] });
            queryClient.invalidateQueries({ queryKey: ['availableRooms'] });
            toast.success('Reservation cancelled.');
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Cancellation failed.'));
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
// 4. GUEST CARD HOOKS
// ==========================================

// Updates the SHARED guest PROFILE (CRM / Guests page). It MUST NOT be used by the guest card
// opened from within a reservation; see useUpdateReservationGuest.
export const useUpdateGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ id, data }) => hotelService.updateGuest(id, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Guest details updated.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 identity conflicts are handled by the relevant UI; this prevents a duplicate toast.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Failed to update guest details.'));
        },
    });
};

// Reservation-specific guest editing: only changes the snapshot of the given reservation.
// Variables: { reservationId, guestId, isMain, data }
export const useUpdateReservationGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ reservationId, guestId, isMain, data }) =>
            isMain
                ? hotelService.updateReservationMainGuest(reservationId, data)
                : hotelService.updateReservationAccompanyingGuest(reservationId, guestId, data),
        onSuccess: () => {
            // The ['dashboard'] prefix refreshes the list, counters, and the ['dashboard','reservation',id] detail.
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Guest details updated for this reservation.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 identity conflicts are handled by the relevant UI; this prevents a duplicate toast.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Failed to update guest details.'));
        },
    });
};

export const useAddAccompanyingGuest = (onSuccessCallBack) => {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: ({ reservationId, data }) => hotelService.addAccompanyingGuest(reservationId, data),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast.success('Accompanying guest added successfully.');
            if (onSuccessCallBack) onSuccessCallBack();
        },
        onError: (error) => {
            // 409 identity conflicts are handled by the relevant UI; this prevents a duplicate toast.
            if (isGuestIdentityConflict(error)) return;
            toast.error(extractApiErrorMessage(error, 'Failed to add accompanying guest.'));
        },
    });
};

// ==========================================
// 5. SYSTEM DATE & NIGHT AUDIT HOOK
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
            // Forecast is refreshed immediately only here, because the system date advanced and no-shows were processed in bulk
            queryClient.invalidateQueries({ queryKey: ['forecast'] });

            toast.success(
                `Night Audit complete! New system date: ${new Date(
                    data.new_system_date
                ).toLocaleDateString('en-GB')}\n(${
                    data.no_shows_processed
                } no-show guest(s) marked.)`,
                { duration: 5000 }
            );
        },
        onError: (error) => {
            toast.error(extractApiErrorMessage(error, 'Night Audit could not be started.'));
        },
    });
};

// ==========================================
// 6. REPORTING AND FORECAST HOOKS
// ==========================================

export const useOccupancyForecast = (startDate, endDate, roomTypeId = '') => {
    const hasBothDates = Boolean(startDate && endDate);
    const hasNoDates = !startDate && !endDate;
    // ISO (YYYY-MM-DD) dates can be compared directly without timezone shift
    const isDateRangeValid = hasNoDates || (hasBothDates && startDate <= endDate);

    return useQuery({
        queryKey: ['forecast', startDate || 'default', endDate || 'default', roomTypeId || 'all'],
        queryFn: ({ signal }) =>
            hotelService.getOccupancyForecast({ startDate, endDate, roomTypeId }, signal),
        enabled: isDateRangeValid,
        // Analytics screen: silently refreshed in the background every 5 minutes, only while open
        staleTime: 1000 * 60 * 5,
        refetchInterval: 1000 * 60 * 5,
        placeholderData: keepPreviousData,
    });
};
