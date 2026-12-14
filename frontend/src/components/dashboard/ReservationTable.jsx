/**
 * Front Desk Reservation Table
 * Fully controlled: filter and sort state lives in Dashboard, and filtering is done on the backend.
 * Infinite scrolling: useInfiniteQuery pages are merged with de-duplication by id,
 * and the next page is requested automatically when the bottom sentinel becomes visible via IntersectionObserver.
 * Filter boxes: text (TextFilterInput) and date (DateFilterInput) are separate components.
 * FilterField handles the shared view, and useDraftValue handles the shared "draft / applied value" logic.
 */

// ==========================================
// 1. IMPORTS
// ==========================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDate } from '../../utils/formatters';
import {
  Calendar, BedDouble, Loader2, Users, Building, KeyRound,
  ArrowUpDown, ArrowUp, ArrowDown, LogIn, LogOut, CheckCircle2, Search, X,
} from 'lucide-react';
import { useReservationAction, useSystemDate } from '../../hooks/useHotelData';

// ==========================================
// 2. CONSTANTS
// ==========================================

// Housekeeping status badge styles (ok / warn / bad / quiet families; always used together with a dot and text)
const ROOM_STATUS_BADGE = {
    VC: 'bg-ok-bg text-ok-fg border-ok-line',
    VD: 'bg-warn-bg text-warn-fg border-warn-line',
    OC: 'bg-ok-bg text-ok-fg border-ok-line',
    OD: 'bg-warn-bg text-warn-fg border-warn-line',
    OOO: 'bg-bad-bg text-bad-fg border-bad-line',
};

const ROOM_STATUS_DOT = {
    VC: 'bg-ok-dot',
    VD: 'bg-warn-dot',
    OC: 'bg-ok-dot',
    OD: 'bg-warn-dot',
    OOO: 'bg-bad-dot',
};

// Reservation status badges (full Tailwind class names are written out so they get compiled)
const RES_STATUS_BADGE = {
    RESERVED: { label: 'Reserved', cls: 'bg-info-bg text-info-fg border-info-line', dot: 'bg-info-dot' },
    IN_HOUSE: { label: 'In House', cls: 'bg-ink text-paper-50 border-ink', dot: 'bg-paper-50' },
    CHECKED_OUT: { label: 'Checked Out', cls: 'bg-quiet-bg text-quiet-fg border-quiet-line', dot: 'bg-quiet-dot' },
    CANCELLED: { label: 'Cancelled', cls: 'bg-bad-bg text-bad-fg border-bad-line', dot: 'bg-bad-dot' },
    NO_SHOW: { label: 'No-Show', cls: 'bg-bad-bg text-bad-fg border-bad-line', dot: 'bg-bad-dot' },
};

// Reservation statuses for which a room block can be assigned
const ASSIGNABLE_STATUSES = ['RESERVED', 'IN_HOUSE'];

const SENTINEL_ROOT_MARGIN = '250px';

// Year range accepted by the date filter (filters out meaningless years such as 0001)
const DATE_YEAR_MIN = 2000;
const DATE_YEAR_MAX = 2100;

// Column definitions (DRY: headers and filter boxes are generated from here.)
const COLUMNS = [
  { sortKey: 'guest', label: 'Guest', filterKey: 'guest' },
  { sortKey: 'room', label: 'Room No', filterKey: 'room', align: 'center' },
  { sortKey: 'roomStatus', label: 'Room Status', filterKey: 'roomStatus', placeholder: 'VC / VD...', align: 'center' },
  { sortKey: 'checkIn', label: 'Check-in', filterKey: 'checkIn', isDate: true },
  { sortKey: 'checkOut', label: 'Check-out', filterKey: 'checkOut', isDate: true },
  { sortKey: 'price', label: 'Balance', filterKey: 'price', align: 'right' },
  { sortKey: 'status', label: 'Status', filterKey: 'status' },
  { sortKey: 'agency', label: 'Agency', filterKey: 'agency' },
];

const COLUMN_COUNT = COLUMNS.length + 1; // + Action

// ==========================================
// 3. HELPER FUNCTIONS
// ==========================================

/**
 * Flattens the pages of useInfiniteQuery data into a single list.
 * During live operation, page drift (OFFSET drift) can return the same record twice; it is de-duplicated by id.
 * Dashboard also uses this function, so the open card and the table are fed from the same source.
 */
export const flattenUniqueResults = (infiniteData) => {
  if (!infiniteData?.pages) return [];

  const seen = new Set();
  const unique = [];

  infiniteData.pages.forEach((page) => {
    (page.results || []).forEach((item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        unique.push(item);
      }
    });
  });

  return unique;
};

// ------------------------------------------
// 3.1 DATE FILTER HELPERS (pure functions: not dependent on React, can be tested on their own)
// Contract with Dashboard: the filter value is always either 'DD.MM.YYYY' or an empty string.
// ------------------------------------------

const pad2 = (value) => String(value).padStart(2, '0');

// Is this a day that actually exists on the calendar? (31 February, month 13, day 0, 29 February in a non-leap year → false)
const isValidCalendarDate = (day, month, year) => {
  if (year < DATE_YEAR_MIN || year > DATE_YEAR_MAX) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(year, month, 0).getDate(); // "day 0 of the month" = last day of the previous month
  return day <= daysInMonth;
};

// Reduces the text typed/pasted into the box to a 'DDMMYYYY' digit string (at most 8 digits).
// ISO (2026-01-01) and single-digit (1.1.2026) pastes are corrected first; otherwise the order would be broken.
const extractDateDigits = (raw) => {
  const text = raw.trim();

  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${pad2(iso[3])}${pad2(iso[2])}${iso[1]}`;

  const dayFirst = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (dayFirst) return `${pad2(dayFirst[1])}${pad2(dayFirst[2])}${dayFirst[3]}`;

  return text.replace(/\D/g, '').slice(0, 8);
};

// Masks the digits: '0101' → '01.01', '01012027' → '01.01.2027'. Does not leave a trailing dot (so Backspace does not get stuck).
const formatDateDigits = (digits) => {
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
};

// Are the digits a complete and valid date that can be sent to the backend?
//  - 4 digits (DDMM)     → defaultYear is added as the year
//  - 8 digits (DDMMYYYY) → the typed year is used
//  - other / invalid     → null (no request is sent)
const resolveDateDigits = (digits, defaultYear) => {
  if (digits.length !== 4 && digits.length !== 8) return null;

  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = digits.length === 8 ? Number(digits.slice(4, 8)) : defaultYear;

  if (!isValidCalendarDate(day, month, year)) return null;
  return `${pad2(day)}.${pad2(month)}.${year}`;
};

// Splits the filter value received from the parent. 'DD.MM.YYYY' (separators . - /) and ISO are accepted.
const parseFilterDate = (value) => {
  const text = String(value ?? '').trim();

  const dayFirst = text.match(/^(\d{2})[./-](\d{2})[./-](\d{4})$/);
  if (dayFirst) return { day: dayFirst[1], month: dayFirst[2], year: dayFirst[3] };

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return { day: iso[3], month: iso[2], year: iso[1] };

  return null;
};

// How the applied filter value is shown in the box:
// if the year is the default year it is hidden ('01.01'), if different it is shown ('01.01.2027') → the screen and the filter never diverge.
const dateFilterToDisplay = (value, defaultYear) => {
  if (!value) return '';
  const parts = parseFilterDate(value);
  if (!parts) return String(value);
  return Number(parts.year) === defaultYear
    ? `${parts.day}.${parts.month}`
    : `${parts.day}.${parts.month}.${parts.year}`;
};

// 'DD.MM.YYYY' → 'YYYY-MM-DD' (the value format of the native calendar picker)
const filterDateToIso = (value) => {
  const parts = parseFilterDate(value);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
};

// 'YYYY-MM-DD' (native calendar picker) → 'DD.MM.YYYY'. Empty string if invalid.
const isoToFilterDate = (iso) => {
  const parts = parseFilterDate(iso);
  if (!parts) return '';
  if (!isValidCalendarDate(Number(parts.day), Number(parts.month), Number(parts.year))) return '';
  return `${parts.day}.${parts.month}.${parts.year}`;
};

// Year used for dates typed without a year.
// In the PMS, "today" is the business date, not the clock time: until the night audit is run, the business date
// may stay the same even though the calendar day has changed. That is why we use the system date instead of the browser clock.
// If systemDate is not 'YYYY-MM-DD' or is missing, we fall back to the browser's year.
const getDefaultFilterYear = (systemDate) => {
  const year = Number(String(systemDate ?? '').slice(0, 4));
  const isUsable = Number.isInteger(year) && year >= DATE_YEAR_MIN && year <= DATE_YEAR_MAX;
  return isUsable ? year : new Date().getFullYear();
};

// ==========================================
// 4. FILTER BOX COMPONENTS
// ==========================================
// NOTE: These components and the hook must be defined OUTSIDE the main component.
// Otherwise they are recreated on every render and the input loses keyboard focus.

// ------------------------------------------
// 4.1 useDraftValue: separates the "value typed in the box (draft)" from the "value sent to Dashboard (applied)"
// ------------------------------------------
// - draft: the text shown in the box.
// - commit(): notifies Dashboard of the value. It does not send the same value twice.
// - If the value from Dashboard differs from the one we sent (changed externally: "clear filters",
//   card click, etc.), the box is updated to that value. The echo of our own commit does not touch the box;
//   this way the box does not suddenly shorten or change while the user is typing.
const useDraftValue = (committedValue, toDisplay, onCommit) => {
    const [draft, setDraft] = useState(() => toDisplay(committedValue));
    const lastCommittedRef = useRef(committedValue);

    useEffect(() => {
        if (committedValue === lastCommittedRef.current) return;
        lastCommittedRef.current = committedValue;
        setDraft(toDisplay(committedValue));
    }, [committedValue, toDisplay]);

    const commit = (nextValue) => {
        if (nextValue === lastCommittedRef.current) return;
        lastCommittedRef.current = nextValue;
        onCommit(nextValue);
    };

    // Discards an incomplete/invalid draft and shows the last applied filter in the box
    const resetDraft = () => setDraft(toDisplay(lastCommittedRef.current));

    return { draft, setDraft, commit, resetDraft };
};

const showAsIs = (value) => value;

// ------------------------------------------
// 4.2 FilterField: view only (search icon, input, clear button, optional right slot)
// ------------------------------------------
const FilterField = ({
    value, placeholder, title, isCentered, isInvalid = false,
    maxLength, inputMode, onChange, onBlur, onClear, children,
}) => {
    const hasValue = value !== '';
    const hasCalendar = Boolean(children);

    const paddingRight = hasValue
        ? (hasCalendar ? 'pr-10' : 'pr-6')
        : (hasCalendar ? 'pr-6' : 'pr-2');

    // Neutral default; ink border when a value is entered, bad family on error
    let stateClass = 'border-control text-ink hover:border-ink-soft focus:border-ink focus:ring-1 focus:ring-ink';
    if (isInvalid) {
        stateClass = 'border-bad-dot text-bad-fg bg-bad-bg/40 ring-1 ring-bad-dot/30';
    } else if (hasValue) {
        stateClass = 'border-ink text-ink bg-surface ring-1 ring-ink';
    }

    return (
        <div className="relative flex items-center">
            <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2 text-ink-faint">
                <Search size={11} strokeWidth={1.75} />
            </span>

            <input
              type="text"
              value={value}
              onChange={onChange}
              onBlur={onBlur}
              placeholder={placeholder}
              title={title}
              maxLength={maxLength}
              inputMode={inputMode}
              aria-invalid={isInvalid || undefined}
              className={`w-full h-7 rounded-md border bg-surface pl-6 py-1 text-xs font-medium text-ink tabular-nums placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none
                ${isCentered ? 'text-center' : 'text-left'}
                ${paddingRight}
                ${stateClass}`}
            />

            {/* Right slot: calendar picker in the date column */}
            {hasCalendar && (
                <div className={`absolute inset-y-0 flex items-center ${hasValue ? 'right-5' : 'right-1'}`} title="Pick from calendar">
                    {children}
                </div>
            )}

            {/* Clear filter */}
            {hasValue && (
                <button
                  type="button"
                  onClick={onClear}
                  className="absolute inset-y-0 right-0 flex items-center pr-1.5 text-ink-faint hover:text-ink cursor-pointer"
                  title="Clear"
                >
                    <X size={12} strokeWidth={1.75} />
                </button>
            )}
        </div>
    );
};

// ------------------------------------------
// 4.3 TextFilterInput: plain text filter (guest, room no, status, agency...)
// No masking or truncation: whatever is typed is sent as-is.
// ------------------------------------------
const TextFilterInput = ({ filterKey, value, placeholder, isCentered, onFilterChange }) => {
    const { draft, setDraft, commit } = useDraftValue(
        value ?? '',
        showAsIs,
        (next) => onFilterChange(filterKey, next),
    );

    const handleChange = (e) => {
        const next = e.target.value;
        setDraft(next);
        commit(next);
    };

    const handleClear = () => {
        setDraft('');
        commit('');
    };

    return (
        <FilterField
          value={draft}
          placeholder={placeholder || 'Search...'}
          isCentered={isCentered}
          onChange={handleChange}
          onClear={handleClear}
        />
    );
};

// ------------------------------------------
// 4.4 DateFilterInput: date filter
// Rules:
//  - Typing 'DD.MM' (4 digits) sends the request with the default year added in the background; the year is not shown in the box.
//  - If the year is also typed ('01012027'), that year is used.
//  - For an incomplete or invalid date, NO request is sent (the current filter stays as-is); the box turns red if invalid.
//  - When leaving the box (blur), the incomplete/invalid draft is discarded and the last applied filter is shown.
//  - If the box is completely emptied, the filter is cleared.
// ------------------------------------------
const DateFilterInput = ({ filterKey, value, placeholder, isCentered, defaultYear, onFilterChange }) => {
    const committedValue = value ?? '';

    // useCallback: the same function is kept as long as defaultYear does not change (so the hook's effect does not run unnecessarily)
    const toDisplay = useCallback(
        (filterValue) => dateFilterToDisplay(filterValue, defaultYear),
        [defaultYear],
    );

    const { draft, setDraft, commit, resetDraft } = useDraftValue(
        committedValue,
        toDisplay,
        (next) => onFilterChange(filterKey, next),
    );

    // Full length (4 or 8 digits) but not a real calendar date → red warning
    const draftDigits = draft.replace(/\D/g, '');
    const isCompleteLength = draftDigits.length === 4 || draftDigits.length === 8;
    const isInvalid = isCompleteLength && !resolveDateDigits(draftDigits, defaultYear);

    const handleChange = (e) => {
        const digits = extractDateDigits(e.target.value);
        setDraft(formatDateDigits(digits));

        if (digits === '') {
            commit('');
            return;
        }

        const resolved = resolveDateDigits(digits, defaultYear);
        if (resolved) commit(resolved);
        // If resolved is null (incomplete or invalid): we deliberately send nothing.
    };

    const handlePickerChange = (e) => {
        const picked = isoToFilterDate(e.target.value); // 'DD.MM.YYYY' or ''
        if (!picked) return;
        setDraft(toDisplay(picked));
        commit(picked);
    };

    const handleClear = () => {
        setDraft('');
        commit('');
    };

    return (
        <FilterField
          value={draft}
          placeholder={placeholder || 'DD.MM.YYYY'}
          title={`If no year is entered, ${defaultYear} is used. For another year, type DD.MM.YYYY.`}
          isCentered={isCentered}
          isInvalid={isInvalid}
          maxLength={10}
          inputMode="numeric"
          onChange={handleChange}
          onBlur={resetDraft}
          onClear={handleClear}
        >
            <input
              type="date"
              value={filterDateToIso(committedValue)}
              min={`${DATE_YEAR_MIN}-01-01`}
              max={`${DATE_YEAR_MAX}-12-31`}
              onChange={handlePickerChange}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
            <Calendar size={12} strokeWidth={1.75} className="pointer-events-none text-ink-faint hover:text-ink" />
        </FilterField>
    );
};

// ------------------------------------------
// 4.5 SortableHeaderWithFilter: sort header + (date or text) filter box
// ------------------------------------------
const SortableHeaderWithFilter = ({
  sortKey, label, filterKey, placeholder, align = 'left', isDate,
  filterValue, defaultYear, sortConfig, onSort, onFilterChange,
}) => {
    const isActive = sortConfig.key === sortKey;
    const isCentered = align === 'center';
    const isRight = align === 'right';

    const SortIcon = !isActive
        ? ArrowUpDown
        : sortConfig.direction === 'asc'
            ? ArrowUp
            : ArrowDown;

    const alignClass = isCentered ? 'text-center' : isRight ? 'text-right' : 'text-left';
    const justifyClass = isCentered ? 'justify-center' : isRight ? 'justify-end' : 'justify-between';

    return (
        <th className={`align-top select-none border-b border-line bg-sunken px-3 py-3 ${alignClass}`}>
            {/* Top part: sort header */}
            <button
                type="button"
                onClick={() => onSort(sortKey)}
                className={`group mb-1.5 flex w-full items-center gap-1 transition duration-150 motion-reduce:transition-none cursor-pointer hover:text-ink ${justifyClass}`}
            >
                <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted group-hover:text-ink">
                    {label}
                </span>
                <span className={`transition duration-150 ${isActive ? 'text-ink' : 'text-ink-faint group-hover:text-ink'}`}>
                    <SortIcon size={11} strokeWidth={1.75} />
                </span>
            </button>

            {/* Bottom part: mini search box */}
            {isDate ? (
                <DateFilterInput
                    filterKey={filterKey}
                    value={filterValue}
                    placeholder={placeholder}
                    isCentered={isCentered}
                    defaultYear={defaultYear}
                    onFilterChange={onFilterChange}
                />
            ) : (
                <TextFilterInput
                    filterKey={filterKey}
                    value={filterValue}
                    placeholder={placeholder}
                    isCentered={isCentered}
                    onFilterChange={onFilterChange}
                />
            )}
        </th>
    );
};

// ==========================================
// 5. MAIN COMPONENT
// ==========================================
const ReservationTable = ({
    query,
    filters,
    onFilterChange,
    sortConfig,
    onSort,
    onRowDoubleClick,
    onOpenRoomAssign,
}) => {
    const {
        data,
        isLoading,
        isError,
        fetchNextPage,
        hasNextPage,
        isFetchingNextPage,
        isPlaceholderData,
    } = query;

    const { checkIn, isCheckingIn, checkOut, isCheckingOut } = useReservationAction();
    const { data: systemDate } = useSystemDate();
    const loadMoreRef = useRef(null);

    // Year used when the date filter has no year typed (system / business date year)
    const defaultYear = useMemo(() => getDefaultFilterYear(systemDate), [systemDate]);

    // Merge pages + de-duplicate (memoized: recalculated only when the data changes.)
    const rows = useMemo(() => flattenUniqueResults(data), [data]);

    // Request the next page when the bottom sentinel becomes visible
    useEffect(() => {
        const node = loadMoreRef.current; // invisible sentinel
        if (!node || !hasNextPage) return undefined;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0]?.isIntersecting && !isFetchingNextPage) {
                    fetchNextPage();
                }
            },
            { rootMargin: SENTINEL_ROOT_MARGIN }
        );

        observer.observe(node);
        return () => observer.disconnect();
    }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

    // ==========================================
    // 5.1 RENDER HELPER FUNCTIONS
    // ==========================================

    // Room No cell: assigned room (Room Move), block assignment icon, or empty
    const renderRoomCell = (item) => {
        const isAssignable = ASSIGNABLE_STATUSES.includes(item.status);

        if (item.room_number) {
            return (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenRoomAssign(item);
                  }}
                  title="Change Room (Room Move)"
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-transparent px-2.5 font-medium tabular-nums text-ink transition duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-sunken cursor-pointer"
                >
                    <BedDouble size={15} strokeWidth={1.75} className="text-ink-muted" />
                    <span>{item.room_number}</span>
                </button>
            );
        }

        if (isAssignable && onOpenRoomAssign) {
            return (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenRoomAssign(item);
                  }}
                  title="Assign Room Block"
                  className="inline-flex size-8 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-soft transition duration-150 motion-reduce:transition-none hover:bg-sunken hover:text-ink cursor-pointer"
                >
                    <KeyRound size={15} strokeWidth={1.75} />
                </button>
            );
        }

        return <span className="text-xs text-ink-faint">—</span>;
    };

    // Check-in / Check-out action button (secondary icon buttons; row actions are not primary)
    const renderActionButtons = (item) => {
        const isFutureArrival = item.check_in_date > systemDate;
        const isFutureDeparture = item.check_out_date > systemDate;

        if (item.status === 'RESERVED') {
            const hasNoRoom = !item.room_id && !item.room;
            const roomStatus = item.room_status || item.room?.status;
            const isRoomDirtyOrInvalid = roomStatus && roomStatus !== 'VC';

            const isDisabled = isCheckingIn || isFutureArrival || hasNoRoom || isRoomDirtyOrInvalid;

            let tooltipText = 'Check guest in (Check-in)';
            if (isFutureArrival) {
                tooltipText = `Arrival date (${formatDate(item.check_in_date)}) has not arrived yet!`;
            } else if (hasNoRoom) {
                tooltipText = 'A room block must be assigned before check-in!';
            } else if (isRoomDirtyOrInvalid) {
                tooltipText = `Room status (${roomStatus}) is not suitable for check-in. Check-in is only possible for Vacant Clean (VC) rooms!`;
            }

            return (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); checkIn(item.id); }}
                  disabled={isDisabled}
                  title={tooltipText}
                  className={`inline-flex size-8 items-center justify-center rounded-lg border transition duration-150 motion-reduce:transition-none
                    ${isDisabled
                      ? 'cursor-not-allowed border-transparent bg-paper-200 text-paper-500'
                      : 'cursor-pointer border-line-strong bg-surface text-ink hover:bg-sunken'}`}
                >
                    {isCheckingIn ? <Loader2 size={15} strokeWidth={1.75} className="animate-spin" /> : <LogIn size={15} strokeWidth={1.75} />}
                </button>
            );
        }

        if (item.status === 'IN_HOUSE') {
            return (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); checkOut(item.id); }}
                  disabled={isCheckingOut || isFutureDeparture}
                  title={isFutureDeparture ? `Departure date (${formatDate(item.check_out_date)}) has not arrived yet!` : `Close Room (Check-out)`}
                  className={`inline-flex size-8 items-center justify-center rounded-lg border transition duration-150 motion-reduce:transition-none
                    ${isFutureDeparture
                      ? 'cursor-not-allowed border-transparent bg-paper-200 text-paper-500'
                      : 'cursor-pointer border-line-strong bg-surface text-ink hover:bg-sunken'}`}
                >
                    {isCheckingOut ? <Loader2 size={15} strokeWidth={1.75} className="animate-spin" /> : <LogOut size={15} strokeWidth={1.75} />}
                </button>
            );
        }

        return (
            <div className="flex justify-end pr-2" title="Action Completed">
                <CheckCircle2 size={16} strokeWidth={1.75} className="text-ink-faint" />
            </div>
        );
    };

    const renderRow = (item) => {
        const guestName = item.guest_full_name || item.guest_name || 'Unnamed Guest';
        const price = Number(item.total_price || 0).toLocaleString('tr-TR', { style: 'currency', currency: 'TRY' });
        const extraGuestCount = (item.total_guest_count || 1) - 1;
        const roomStatusClass = ROOM_STATUS_BADGE[item.room_status] || 'bg-quiet-bg text-quiet-fg border-quiet-line';
        const roomStatusDot = ROOM_STATUS_DOT[item.room_status] || 'bg-quiet-dot';
        const resStatus = RES_STATUS_BADGE[item.status] || { label: item.status?.replace('_', ' '), cls: 'bg-quiet-bg text-quiet-fg border-quiet-line', dot: 'bg-quiet-dot' };

        return (
            <tr
              key={item.id}
              onDoubleClick={() => onRowDoubleClick && onRowDoubleClick(item)}
              className="transition duration-150 motion-reduce:transition-none hover:bg-canvas"
            >
                {/* GUEST */}
                <td className="h-14 px-4 text-left">
                    <div className="flex items-center gap-2">
                        <span className="font-medium text-ink">{guestName}</span>
                        {extraGuestCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-line bg-sunken px-1.5 py-0.5 text-xs font-medium tabular-nums text-ink-muted">
                                <Users size={11} strokeWidth={1.75} /> +{extraGuestCount}
                            </span>
                        )}
                    </div>
                </td>

                {/* ROOM NO */}
                <td className="h-14 px-4 text-center">
                    <div className="flex items-center justify-center">
                        {renderRoomCell(item)}
                    </div>
                </td>

                {/* ROOM STATUS */}
                <td className="h-14 px-4 text-center">
                    <div className="flex items-center justify-center">
                        {item.room_status ? (
                            <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${roomStatusClass}`}>
                                <span className={`size-1.5 rounded-full ${roomStatusDot}`} aria-hidden="true" />
                                {item.room_status}
                            </span>
                        ) : (
                            <span className="text-xs text-ink-faint">—</span>
                        )}
                    </div>
                </td>

                {/* CHECK-IN */}
                <td className="h-14 px-4 text-left">
                    <div className="flex items-center gap-1.5 tabular-nums text-ink-soft">
                        <Calendar size={14} strokeWidth={1.75} className="text-ink-muted" />
                        {formatDate(item.check_in_date)}
                    </div>
                </td>

                {/* CHECK-OUT */}
                <td className="h-14 px-4 text-left">
                    <div className="flex items-center gap-1.5 tabular-nums text-ink-soft">
                        <Calendar size={14} strokeWidth={1.75} className="text-ink-muted" />
                        {formatDate(item.check_out_date)}
                    </div>
                </td>

                {/* BALANCE */}
                <td className="h-14 px-4 text-right font-medium tabular-nums text-ink">{price}</td>

                {/* STATUS */}
                <td className="h-14 px-4 text-left">
                    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${resStatus.cls}`}>
                        <span className={`size-1.5 rounded-full ${resStatus.dot}`} aria-hidden="true" />
                        {resStatus.label}
                    </span>
                </td>

                {/* AGENCY */}
                <td className="h-14 px-4 text-left">
                    <div className="flex items-center gap-1.5 text-ink-soft">
                        <Building size={14} strokeWidth={1.75} className="text-ink-muted" />
                        <span className="text-sm">
                            {item.agency_display || item.agency}
                        </span>
                    </div>
                </td>

                {/* ACTION */}
                <td className="h-14 px-4 text-right">
                    <div className="flex justify-end">
                        {renderActionButtons(item)}
                    </div>
                </td>
            </tr>
        );
    };

    const renderBody = () => {
        if (isLoading && rows.length === 0) {
            return (
                <tr>
                    <td colSpan={COLUMN_COUNT} className="py-12">
                        <div className="flex flex-col items-center justify-center text-ink-muted">
                            <Loader2 size={24} strokeWidth={1.75} className="mb-3 animate-spin motion-reduce:animate-none text-ink-faint" />
                            <span className="text-sm">Loading records...</span>
                        </div>
                    </td>
                </tr>
            );
        }

        if (isError) {
            return (
                <tr>
                    <td colSpan={COLUMN_COUNT} className="py-12 text-center text-sm text-bad-fg">
                        An error occurred while loading records. Please try again.
                    </td>
                </tr>
            );
        }

        if (rows.length === 0) {
            return (
                <tr>
                    <td colSpan={COLUMN_COUNT} className="py-12 text-center text-sm text-ink-muted">
                        No records match the search criteria.
                    </td>
                </tr>
            );
        }

        return (
            <>
                {rows.map(renderRow)}

                {hasNextPage && (
                    <tr>
                        <td colSpan={COLUMN_COUNT} className="p-0">
                            <div ref={loadMoreRef} className="flex items-center justify-center py-4 text-ink-muted">
                                {isFetchingNextPage && (
                                    <>
                                        <Loader2 size={16} strokeWidth={1.75} className="mr-2 animate-spin motion-reduce:animate-none" />
                                        <span className="text-xs">Loading more records...</span>
                                    </>
                                )}
                            </div>
                        </td>
                    </tr>
                )}

                {!hasNextPage && (
                    <tr>
                        <td colSpan={COLUMN_COUNT} className="py-4 text-center text-xs text-ink-faint">
                            All records are listed.
                        </td>
                    </tr>
                )}
            </>
        );
    };

    // ==========================================
    // 6. RENDER
    // ==========================================
    return (
        <div className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <div className="custom-scrollbar overflow-x-auto">
                <table className="w-full border-collapse whitespace-nowrap text-left text-sm text-ink">
                    <thead>
                        <tr>
                            {COLUMNS.map((column) => (
                                <SortableHeaderWithFilter
                                    key={column.sortKey}
                                    sortKey={column.sortKey}
                                    label={column.label}
                                    filterKey={column.filterKey}
                                    placeholder={column.placeholder}
                                    align={column.align}
                                    isDate={column.isDate}
                                    filterValue={filters[column.filterKey]}
                                    defaultYear={defaultYear}
                                    sortConfig={sortConfig}
                                    onSort={onSort}
                                    onFilterChange={onFilterChange}
                                />
                            ))}
                            <th className="border-b border-line bg-sunken px-4 py-3 text-right align-middle">
                                <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">Action</span>
                            </th>
                        </tr>
                    </thead>

                    <tbody
                      className={`divide-y divide-line transition-opacity duration-150 motion-reduce:transition-none ${
                        isPlaceholderData ? 'opacity-60' : 'opacity-100'
                      }`}
                    >
                        {renderBody()}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

export default ReservationTable;
