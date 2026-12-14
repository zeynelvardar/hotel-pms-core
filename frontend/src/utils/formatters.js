/**
 * Central date formatting and local date calculation helpers (pure functions).
 * All date operations use the local calendar to avoid UTC timezone shifts.
 */

// Intl formatters cached at module level (avoids GC overhead inside loops)
const SHORT_MONTH_FMT = new Intl.DateTimeFormat('en-GB', { month: 'short' });
const SHORT_WEEKDAY_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const FULL_DATE_FMT = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    weekday: 'long',
});

/**
 * Converts an ISO date string (YYYY-MM-DD) into a local Date object without UTC shift.
 */
export const parseLocalDate = (isoDate) => {
    if (!isoDate || typeof isoDate !== 'string') return null;

    const cleanDate = isoDate.split('T')[0];
    const parts = cleanDate.split('-');
    if (parts.length !== 3) return null;

    const [year, month, day] = parts.map(Number);
    if (isNaN(year) || isNaN(month) || isNaN(day)) return null;

    return new Date(year, month - 1, day);
};

/**
 * Converts a local Date object into an ISO date string (YYYY-MM-DD).
 */
export const toISODate = (dateObj) => {
    if (!(dateObj instanceof Date) || isNaN(dateObj.getTime())) return '';

    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
};

/**
 * Adds/subtracts the given number of days to an ISO date (YYYY-MM-DD) and returns an ISO string.
 */
export const addDaysISO = (baseIsoDate, days) => {
    const date = parseLocalDate(baseIsoDate);
    if (!date) return '';

    date.setDate(date.getDate() + days);
    return toISODate(date);
};

/**
 * Returns the first and last day of the month containing the given ISO date
 * (or of the month shifted by monthOffset) as { start, end } ISO strings.
 */
export const getMonthBounds = (baseIsoDate, monthOffset = 0) => {
    const base = parseLocalDate(baseIsoDate);
    if (!base) return { start: '', end: '' };

    const firstDay = new Date(base.getFullYear(), base.getMonth() + monthOffset, 1);
    const lastDay = new Date(base.getFullYear(), base.getMonth() + monthOffset + 1, 0);

    return {
        start: toISODate(firstDay),
        end: toISODate(lastDay),
    };
};

/**
 * Produces enriched date labels for the Forecast chart and daily breakdown table.
 */
export const formatForecastDate = (isoDate) => {
    const date = parseLocalDate(isoDate);
    if (!date) {
        return {
            shortAxis: isoDate || '-',
            tableDate: '-',
            weekdayShort: '-',
            fullFormatted: isoDate || '-',
            isWeekend: false,
        };
    }

    const dayOfWeek = date.getDay(); // 0: Sunday, 6: Saturday
    const dayPadded = String(date.getDate()).padStart(2, '0');
    const monthPadded = String(date.getMonth() + 1).padStart(2, '0');

    return {
        shortAxis: `${dayPadded} ${SHORT_MONTH_FMT.format(date)}`,
        tableDate: `${dayPadded}.${monthPadded}.${date.getFullYear()}`,
        weekdayShort: SHORT_WEEKDAY_FMT.format(date),
        fullFormatted: FULL_DATE_FMT.format(date),
        isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
    };
};

/**
 * Converts an ISO date string (YYYY-MM-DD) to a user-friendly DD-MM-YYYY format.
 */
export const formatDate = (dateStr) => {
    if (!dateStr) return '-';
    const [year, month, day] = dateStr.split('T')[0].split('-');
    if (!year || !month || !day) return dateStr;
    return `${day}-${month}-${year}`;
};

/**
 * Returns the next day (YYYY-MM-DD) after the given ISO date.
 */
export const getNextDay = (dateStr) => addDaysISO(dateStr, 1);

/**
 * Masks user input live into DD.MM.YYYY format (automatic year completion was cancelled).
 */
export const maskDateInput = (value) => {
    let digits = value.replace(/\D/g, '').slice(0, 8);

    if (digits.length <= 2) {
        return digits;
    }
    if (digits.length <= 4) {
        return `${digits.slice(0, 2)}.${digits.slice(2)}`;
    }
    return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 8)}`;
};

/**
 * Converts a masked DD.MM.YYYY date into the ISO (YYYY-MM-DD) format expected by the backend.
 */
export const parseMaskedDateToISO = (maskedDate) => {
    if (!maskedDate || maskedDate.length !== 10) return null;
    const [day, month, year] = maskedDate.split('.');
    if (!day || !month || !year || year.length !== 4) return null;
    return `${year}-${month}-${day}`;
};