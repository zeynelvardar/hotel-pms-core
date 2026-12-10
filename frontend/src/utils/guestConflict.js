/**
 * Repeat Guest kimlik çakışması (HTTP 409) yardımcıları.
 * Backend sözleşmesi: { errors: { code: "guest_identity_conflict", existing_guest: { id, first_name, last_name, tc_no } } }
 */

export const GUEST_IDENTITY_CONFLICT_CODE = 'guest_identity_conflict';

const getConflictPayload = (error) => {
    const data = error?.response?.data;
    if (!data) return null;
    if (data.code === GUEST_IDENTITY_CONFLICT_CODE) return data;
    if (data.errors?.code === GUEST_IDENTITY_CONFLICT_CODE) return data.errors;
    return null;
};

export const isGuestIdentityConflict = (error) =>
    error?.response?.status === 409 && Boolean(getConflictPayload(error));

export const getConflictGuest = (error) => getConflictPayload(error)?.existing_guest ?? null;