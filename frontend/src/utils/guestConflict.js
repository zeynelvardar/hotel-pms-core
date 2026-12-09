/**
 * Repeat Guest kimlik çakışması (HTTP 409) yardımcıları.
 * Backend sözleşmesi: { code: "guest_identity_conflict", existing_guest: { id, first_name, last_name, tc_no } }
 */

export const GUEST_IDENTITY_CONFLICT_CODE = 'guest_identity_conflict';

export const isGuestIdentityConflict = (error) =>
    error?.response?.status === 409 &&
    error?.response?.data?.code === GUEST_IDENTITY_CONFLICT_CODE;

export const getConflictGuest = (error) => error?.response?.data?.existing_guest ?? null;
