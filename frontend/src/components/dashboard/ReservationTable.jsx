/**
 * Ön Büro Rezervasyon Tablosu
 * Tamamen kontrollüdür: filtre ve sıralama state'i Dashboard'dadır, filtreleme backend'de yapılır.
 * Sonsuz kaydırma: useInfiniteQuery sayfaları id bazlı tekilleştirilerek birleştirilir,
 * alt sentinel IntersectionObserver ile görününce sonraki sayfa otomatik istenir.
 * Filtre kutuları: metin (TextFilterInput) ve tarih (DateFilterInput) ayrı bileşenlerdir.
 * Ortak görünümü FilterField, ortak "taslak / uygulanan değer" mantığını useDraftValue üstlenir.
 */

// ==========================================
// 1. İÇE AKTARIMLAR (IMPORTS)
// ==========================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDate } from '../../utils/formatters';
import {
  Calendar, BedDouble, Loader2, Users, Building, KeyRound,
  ArrowUpDown, ArrowUp, ArrowDown, LogIn, LogOut, CheckCircle2, Search, X,
} from 'lucide-react';
import { useReservationAction, useSystemDate } from '../../hooks/useHotelData';

// ==========================================
// 2. SABİTLER
// ==========================================

// Housekeeping statü rozet stilleri
const ROOM_STATUS_BADGE = {
  VC: 'bg-emerald-50 text-emerald-600 border-emerald-200',
  VD: 'bg-rose-50 text-rose-600 border-rose-200',
  OC: 'bg-blue-50 text-blue-600 border-blue-200',
  OD: 'bg-amber-50 text-amber-600 border-amber-200',
  OOO: 'bg-slate-200 text-slate-700 border-slate-300',
};

// Aktif oda blokajı yapılabilen rezervasyon statüleri
const ASSIGNABLE_STATUSES = ['RESERVED', 'IN_HOUSE'];

const SENTINEL_ROOT_MARGIN = '250px';

// Tarih filtresinde kabul edilen yıl aralığı (0001 gibi anlamsız yılları eler)
const DATE_YEAR_MIN = 2000;
const DATE_YEAR_MAX = 2100;

// Sütun tanımları (DRY: başlık ve filtre kutuları buradan üretilir.)
const COLUMNS = [
  { sortKey: 'guest', label: 'Misafir', filterKey: 'guest' },
  { sortKey: 'room', label: 'Oda No', filterKey: 'room', align: 'center' },
  { sortKey: 'roomStatus', label: 'Oda Durumu', filterKey: 'roomStatus', placeholder: 'VC / VD...', align: 'center' },
  { sortKey: 'checkIn', label: 'Check-in', filterKey: 'checkIn', isDate: true },
  { sortKey: 'checkOut', label: 'Check-out', filterKey: 'checkOut', isDate: true },
  { sortKey: 'price', label: 'Bakiye', filterKey: 'price' },
  { sortKey: 'status', label: 'Statü', filterKey: 'status' },
  { sortKey: 'agency', label: 'Acenta', filterKey: 'agency' },
];

const COLUMN_COUNT = COLUMNS.length + 1; // + Aksiyon

// ==========================================
// 3. YARDIMCI FONKSİYONLAR
// ==========================================

/**
 * useInfiniteQuery verisindeki sayfaları tek listeye indirger.
 * Canlı operasyonda sayfa kayması (OFFSET drift) aynı kaydı iki kez döndürebilir; id ile tekilleştirilir.
 * Dashboard da bu fonksiyonu kullanır, böylece açık kart ile tablo aynı kaynaktan beslenir.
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
// 3.1 TARİH FİLTRESİ YARDIMCILARI (saf fonksiyonlar: React'e bağımlı değil, tek başına test edilebilir)
// Dashboard ile sözleşme: filtre değeri her zaman 'GG.AA.YYYY' formatında ya da boş string'dir.
// ------------------------------------------

const pad2 = (value) => String(value).padStart(2, '0');

// Takvimde gerçekten var olan bir gün mü? (31 Şubat, 13. ay, 0. gün, 29 Şubat'ın olmadığı yıl → false)
const isValidCalendarDate = (day, month, year) => {
  if (year < DATE_YEAR_MIN || year > DATE_YEAR_MAX) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(year, month, 0).getDate(); // "ayın 0. günü" = önceki ayın son günü
  return day <= daysInMonth;
};

// Kutuya yazılan/yapıştırılan metni 'GGAAYYYY' rakam dizisine indirger (en fazla 8 hane).
// ISO (2026-01-01) ve tek haneli (1.1.2026) yapıştırmalar önce düzeltilir; yoksa sıra bozulurdu.
const extractDateDigits = (raw) => {
  const text = raw.trim();

  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${pad2(iso[3])}${pad2(iso[2])}${iso[1]}`;

  const dayFirst = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (dayFirst) return `${pad2(dayFirst[1])}${pad2(dayFirst[2])}${dayFirst[3]}`;

  return text.replace(/\D/g, '').slice(0, 8);
};

// Rakamları maskeler: '0101' → '01.01', '01012027' → '01.01.2027'. Sonda asılı nokta bırakmaz (Backspace takılmaz).
const formatDateDigits = (digits) => {
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
};

// Rakamlar backend'e gidebilecek tam ve geçerli bir tarih mi?
//  - 4 hane (GGAA)     → yıl olarak defaultYear eklenir
//  - 8 hane (GGAAYYYY) → yazılan yıl kullanılır
//  - diğer / geçersiz  → null (istek atılmaz)
const resolveDateDigits = (digits, defaultYear) => {
  if (digits.length !== 4 && digits.length !== 8) return null;

  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = digits.length === 8 ? Number(digits.slice(4, 8)) : defaultYear;

  if (!isValidCalendarDate(day, month, year)) return null;
  return `${pad2(day)}.${pad2(month)}.${year}`;
};

// Parent'tan gelen filtre değerini parçalara ayırır. 'GG.AA.YYYY' (ayraç . - /) ve ISO kabul edilir.
const parseFilterDate = (value) => {
  const text = String(value ?? '').trim();

  const dayFirst = text.match(/^(\d{2})[./-](\d{2})[./-](\d{4})$/);
  if (dayFirst) return { day: dayFirst[1], month: dayFirst[2], year: dayFirst[3] };

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return { day: iso[3], month: iso[2], year: iso[1] };

  return null;
};

// Uygulanmış filtre değerini kutuda nasıl göstereceğimiz:
// yıl varsayılan yılsa gizlenir ('01.01'), farklıysa gösterilir ('01.01.2027') → ekran ile filtre hiç ayrışmaz.
const dateFilterToDisplay = (value, defaultYear) => {
  if (!value) return '';
  const parts = parseFilterDate(value);
  if (!parts) return String(value);
  return Number(parts.year) === defaultYear
    ? `${parts.day}.${parts.month}`
    : `${parts.day}.${parts.month}.${parts.year}`;
};

// 'GG.AA.YYYY' → 'YYYY-MM-DD' (native takvim seçicinin value formatı)
const filterDateToIso = (value) => {
  const parts = parseFilterDate(value);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
};

// 'YYYY-MM-DD' (native takvim seçici) → 'GG.AA.YYYY'. Geçersizse boş string.
const isoToFilterDate = (iso) => {
  const parts = parseFilterDate(iso);
  if (!parts) return '';
  if (!isValidCalendarDate(Number(parts.day), Number(parts.month), Number(parts.year))) return '';
  return `${parts.day}.${parts.month}.${parts.year}`;
};

// Yıl yazılmayan tarihlerde kullanılacak yıl.
// PMS'te "bugün" saat değil iş günüdür (business date): gece denetimi (night audit) yapılana kadar
// takvim günü değişse bile iş günü eskisi kalabilir. Bu yüzden tarayıcı saati yerine sistem tarihini kullanırız.
// systemDate 'YYYY-MM-DD' değilse ya da gelmediyse tarayıcı yılına düşülür.
const getDefaultFilterYear = (systemDate) => {
  const year = Number(String(systemDate ?? '').slice(0, 4));
  const isUsable = Number.isInteger(year) && year >= DATE_YEAR_MIN && year <= DATE_YEAR_MAX;
  return isUsable ? year : new Date().getFullYear();
};

// ==========================================
// 4. FİLTRE KUTUSU BİLEŞENLERİ
// ==========================================
// DİKKAT: Bu bileşenler ve hook ana bileşenin DIŞINDA tanımlanmalıdır.
// Aksi halde her render'da yeniden oluşur ve input klavye odağını kaybeder.

// ------------------------------------------
// 4.1 useDraftValue: "kutuda yazılan (taslak)" ile "Dashboard'a gönderilen (uygulanan)" değeri ayırır
// ------------------------------------------
// - draft: kutuda görünen metin.
// - commit(): değeri Dashboard'a bildirir. Aynı değeri tekrar göndermez.
// - Dashboard'dan gelen değer BİZİM gönderdiğimizden farklıysa (dışarıdan değişmiş: "filtreleri temizle",
//   kart tıklaması vb.) kutu o değere göre güncellenir. Kendi gönderdiğimizin yankısında kutuya dokunulmaz;
//   böylece kullanıcı yazarken kutu aniden kısalıp değişmez.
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

    // Yarım / geçersiz taslağı atıp son uygulanan filtreyi kutuda gösterir
    const resetDraft = () => setDraft(toDisplay(lastCommittedRef.current));

    return { draft, setDraft, commit, resetDraft };
};

const showAsIs = (value) => value;

// ------------------------------------------
// 4.2 FilterField: sadece görünüm (arama ikonu, input, temizle butonu, isteğe bağlı sağ slot)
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

    let stateClass = 'border-slate-300 text-slate-700 hover:border-slate-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20';
    if (isInvalid) {
        stateClass = 'border-rose-500 ring-1 ring-rose-500/20 text-rose-700 bg-rose-50/20';
    } else if (hasValue) {
        stateClass = 'border-blue-500 ring-1 ring-blue-500/20 text-blue-900 bg-blue-50/20';
    }

    return (
        <div className="relative flex items-center">
            <span className="absolute inset-y-0 left-0 pl-2 flex items-center pointer-events-none text-slate-400">
                <Search size={11} />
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
              className={`w-full bg-white border rounded px-2 pl-6 py-1 text-[11px] font-medium outline-none transition-all shadow-2xs
                ${isCentered ? 'text-center' : 'text-left'}
                ${paddingRight}
                ${stateClass}`}
            />

            {/* Sağ slot: tarih kolonunda takvim seçici */}
            {hasCalendar && (
                <div className={`absolute inset-y-0 flex items-center ${hasValue ? 'right-5' : 'right-1'}`} title="Takvimden Seç">
                    {children}
                </div>
            )}

            {/* Filtre temizleme */}
            {hasValue && (
                <button
                  type="button"
                  onClick={onClear}
                  className="absolute inset-y-0 right-0 pr-1.5 flex items-center text-slate-400 hover:text-slate-600 cursor-pointer"
                  title="Temizle"
                >
                    <X size={12} />
                </button>
            )}
        </div>
    );
};

// ------------------------------------------
// 4.3 TextFilterInput: düz metin filtresi (misafir, oda no, statü, acenta...)
// Hiçbir maskeleme / kesme yok: ne yazıldıysa o gider.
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
          placeholder={placeholder || 'Ara...'}
          isCentered={isCentered}
          onChange={handleChange}
          onClear={handleClear}
        />
    );
};

// ------------------------------------------
// 4.4 DateFilterInput: tarih filtresi
// Kurallar:
//  - 'GG.AA' (4 hane) yazılınca varsayılan yıl arka planda eklenip istek gider; kutuda yıl görünmez.
//  - Yıl da yazılırsa ('01012027') o yıl kullanılır.
//  - Yarım ya da geçersiz tarih için istek ATILMAZ (mevcut filtre aynen kalır); geçersizse kutu kırmızı olur.
//  - Kutudan çıkıldığında (blur) yarım/geçersiz taslak silinir, son uygulanan filtre gösterilir.
//  - Kutu tamamen boşalırsa filtre temizlenir.
// ------------------------------------------
const DateFilterInput = ({ filterKey, value, placeholder, isCentered, defaultYear, onFilterChange }) => {
    const committedValue = value ?? '';

    // useCallback: defaultYear değişmedikçe aynı fonksiyon kalsın (hook'un effect'i gereksiz çalışmasın)
    const toDisplay = useCallback(
        (filterValue) => dateFilterToDisplay(filterValue, defaultYear),
        [defaultYear],
    );

    const { draft, setDraft, commit, resetDraft } = useDraftValue(
        committedValue,
        toDisplay,
        (next) => onFilterChange(filterKey, next),
    );

    // Tam uzunlukta (4 veya 8 hane) ama takvimde olmayan tarih → kırmızı uyarı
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
        // resolved null ise (yarım veya geçersiz): bilerek hiçbir şey göndermiyoruz.
    };

    const handlePickerChange = (e) => {
        const picked = isoToFilterDate(e.target.value); // 'GG.AA.YYYY' ya da ''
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
          placeholder={placeholder || 'GG.AA.YYYY'}
          title={`Yıl yazmazsanız ${defaultYear} kabul edilir. Başka yıl için GG.AA.YYYY yazın.`}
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
            <Calendar size={12} className="text-slate-400 hover:text-blue-600 pointer-events-none" />
        </FilterField>
    );
};

// ------------------------------------------
// 4.5 SortableHeaderWithFilter: sıralama başlığı + (tarih ya da metin) filtre kutusu
// ------------------------------------------
const SortableHeaderWithFilter = ({
  sortKey, label, filterKey, placeholder, align = 'left', isDate,
  filterValue, defaultYear, sortConfig, onSort, onFilterChange,
}) => {
    const isActive = sortConfig.key === sortKey;
    const isCentered = align === 'center';

    const SortIcon = !isActive
        ? ArrowUpDown
        : sortConfig.direction === 'asc'
            ? ArrowUp
            : ArrowDown;

    return (
        <th className={`py-3 px-3 align-top select-none bg-slate-50 border-b border-slate-200 ${isCentered ? 'text-center' : 'text-left'}`}>
            {/* Üst kısım: sıralama başlığı */}
            <button
                type="button"
                onClick={() => onSort(sortKey)}
                className={`flex items-center gap-1 w-full cursor-pointer hover:text-blue-600 transition-colors group mb-1.5 ${
                    isCentered ? 'justify-center' : 'justify-between'
                }`}
            >
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    {label}
                </span>
                <span className="text-slate-400 group-hover:text-blue-600 transition-colors">
                    <SortIcon size={11} className={isActive ? 'text-blue-600' : undefined} />
                </span>
            </button>

            {/* Alt kısım: mini arama kutusu */}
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
// 5. ANA BİLEŞEN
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

    // Tarih filtresinde yıl yazılmazsa kullanılacak yıl (sistem/iş günü yılı)
    const defaultYear = useMemo(() => getDefaultFilterYear(systemDate), [systemDate]);

    // Sayfaları birleştir + tekilleştir (memoize: yalnızca veri değişince yeniden hesaplanır.)
    const rows = useMemo(() => flattenUniqueResults(data), [data]);

    // Alt sentinel görünce bir sonraki sayfayı iste
    useEffect(() => {
        const node = loadMoreRef.current; // görünmez nöbetçi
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
    // 5.1 YARDIMCI RENDER FONKSİYONLARI
    // ==========================================
    
    // Oda No hücresi: atanmış oda (Room Move), blokaj atama ikonu veya boş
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
                  title="Odayı Değiştir (Room Move)"
                  className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg font-bold text-slate-700 hover:bg-blue-50 hover:text-blue-700 border border-transparent hover:border-blue-200 transition-all cursor-pointer"
                >
                    <BedDouble size={16} className="text-blue-500" />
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
                  title="Oda Blokajı Ata"
                  className="inline-flex items-center justify-center p-1.5 rounded-lg bg-amber-50 hover:bg-blue-50 text-amber-600 hover:text-blue-600 border border-amber-200 hover:border-blue-300 shadow-2xs transition-all cursor-pointer hover:scale-105 active:scale-95"
                >
                    <KeyRound size={16} />
                </button>
            );
        }

        return <span className="text-xs font-semibold text-slate-300">-</span>;
    };

    // Check-in / Check-Out aksiyon butonu
    const renderActionButtons = (item) => {
        const isFutureArrival = item.check_in_date > systemDate;
        const isFutureDeparture = item.check_out_date > systemDate;

        if (item.status === 'RESERVED') {
            const hasNoRoom = !item.room_id && !item.room;
            const roomStatus = item.room_status || item.room?.status;
            const isRoomDirtyOrInvalid = roomStatus && roomStatus !== 'VC';

            const isDisabled = isCheckingIn || isFutureArrival || hasNoRoom || isRoomDirtyOrInvalid;

            let tooltipText = 'Misafiri Otele Al (Check-in)';
            if (isFutureArrival) {
                tooltipText = `Giriş tarihi (${formatDate(item.check_in_date)}) henüz gelmedi!`;
            } else if (hasNoRoom) {
                tooltipText = 'Check-in işlemi için önce odaya blokaj atılmalıdır!';
            } else if (isRoomDirtyOrInvalid) {
                tooltipText = `Oda durumu (${roomStatus}) check-in için uygun değil. Yalnızca Boş-Temiz (VC) odalara check-in yapılabilir!`;
            }

            return (
                <button
                  onClick={(e) => { e.stopPropagation(); checkIn(item.id); }}
                  disabled={isDisabled}
                  title={tooltipText}
                  className={`p-2 rounded-lg text-white transition-all shadow-sm cursor-pointer hover:scale-105 active:scale-95
                    ${isDisabled ? 'bg-slate-300 text-slate-100 cursor-not-allowed shadow-none' : 'bg-emerald-500 hover:bg-emerald-600'}`}
                >
                    {isCheckingIn ? <Loader2 size={18} className="animate-spin" /> : <LogIn size={18} />} 
                </button>
            );
        }

        if (item.status === 'IN_HOUSE') {
            return (
                <button
                  onClick={(e) => { e.stopPropagation(); checkOut(item.id); }}
                  disabled={isCheckingOut || isFutureDeparture}
                  title={isFutureDeparture ? `Çıkış tarihi (${formatDate(item.check_out_date)}) henüz gelmedi!` : `Odayı Kapat (Check-out)`}
                  className={`p-2 rounded-lg text-white transition-all shadow-sm cursor-pointer hover:scale-105 active:scale-95
                    ${isFutureDeparture ? 'bg-slate-300 text-slate-100 cursor-not-allowed shadow-none' : 'bg-rose-500 hover:bg-rose-600'}`}
                >
                    {isCheckingOut ? <Loader2 size={18} className="animate-spin" /> : <LogOut size={18} />}
                </button>
            );
        }

        return (
            <div className="flex justify-end pr-2" title="İşlem Tamamlandı">
                <CheckCircle2 size={20} className="text-slate-300" />
            </div>
        );
    };

    const renderRow = (item) => {
        const guestName = item.guest_full_name || item.guest_name || 'İsimsiz Misafir';
        const price = Number(item.total_price || 0).toLocaleString('tr-TR', {style: 'currency', currency: 'TRY' });
        const extraGuestCount = (item.total_guest_count || 1) -1;
        const roomStatusClass = ROOM_STATUS_BADGE[item.room_status] || 'bg-slate-100 text-slate-600 border-slate-200';

        return (
            <tr
              key={item.id}
              onDoubleClick={() => onRowDoubleClick && onRowDoubleClick(item)}
              className="hover:bg-slate-50/70 transition-colors"
            >
                {/* MİSAFİR */}
                <td className="py-3.5 px-4">
                    <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-800">{guestName}</span>
                        {extraGuestCount > 0 && (
                            <span className="flex items-center gap-1 bg-slate-100 text-slate-500 text-[10px] font-bold px-1.5 py-0.5 rounded">
                                <Users size={10} /> +{extraGuestCount}
                            </span>
                        )}
                    </div>
                </td>

                {/* ODA NO */}
                <td className="py-3.5 px-4 text-xs font-medium text-center">
                    <div className="flex items-center justify-center">
                        {renderRoomCell(item)}
                    </div>
                </td>

                {/* ODA DURUMU */}
                <td className="py-3.5 px-4 text-center">
                    <div className="flex items-center justify-center">
                        {item.room_status ? (
                            <span className={`text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-md border ${roomStatusClass}`}>
                                {item.room_status}
                            </span>
                        ) : (
                            <span className="text-xs font-semibold text-slate-300">-</span>
                        )}
                    </div>
                </td>

                {/* CHECK-IN */}
                <td className="py-3.5 px-4 text-slate-600 font-medium">
                    <div className="flex items-center gap-1.5">
                        <Calendar size={14} className="text-emerald-500" />
                        {formatDate(item.check_in_date)}
                    </div>
                </td>

                {/* CHECK-OUT */}
                <td className="py-3.5 px-4 text-slate-600 font-medium">
                    <div className="flex items-center gap-1.5">
                        <Calendar size={14} className="text-rose-400" />
                        {formatDate(item.check_out_date)}
                    </div>
                </td>

                {/* BAKİYE */}
                <td className="py-3.5 px-4 font-black text-slate-700">{price}</td>

                {/* STATÜ */}
                <td className="py-3.5 px-4">
                    <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border
                        ${item.status === 'RESERVED' ? 'bg-indigo-50 border-indigo-100 text-indigo-600' : ''}
                        ${item.status === 'IN_HOUSE' ? 'bg-blue-50 border-blue-100 text-blue-600' : ''}
                        ${item.status === 'CHECKED_OUT' ? 'bg-slate-100 border-slate-200 text-slate-600' : ''}
                        ${['CANCELLED', 'NO_SHOW'].includes(item.status) ? 'bg-rose-50 border-rose-100 text-rose-600' : ''}
                        `}>
                            {item.status?.replace('_', ' ')}
                    </span>
                </td>

                {/* ACENTA */}
                <td className="py-3.5 px-4">
                    <div className="flex items-center gap-1.5 text-slate-600">
                        <Building size={14} className="text-slate-400" />
                        <span className="text-xs font-semibold uppercase tracking-wider">
                            {item.agency_display || item.agency}
                        </span>
                    </div>
                </td>

                {/* AKSİYON */}
                <td className="py-3.5 px-4 text-right">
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
                        <div className="flex flex-col items-center justify-center text-slate-500">
                            <Loader2 size={28} className="animate-spin mb-3 text-slate-400" />
                            <span className="text-sm font-medium">Kayıtlar Yükleniyor...</span>
                        </div>
                    </td>
                </tr>
            );
        }

        if (isError) {
            return (
                <tr>
                    <td colSpan={COLUMN_COUNT} className="text-center py-12 text-rose-500 text-xs font-semibold">
                        Kayıtlar yüklenirken bir hata oluştu. Lütfen tekrar deneyin.
                    </td>
                </tr>
            );
        }

        if (rows.length === 0) {
            return (
                <tr>
                    <td colSpan={COLUMN_COUNT} className="text-center py-12 text-slate-400 text-xs font-semibold">
                        Arama kriterlerine uygun kayıt bulunamadı.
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
                            <div ref={loadMoreRef} className="flex items-center justify-center py-4 text-slate-400">
                                {isFetchingNextPage && (
                                    <>
                                        <Loader2 size={18} className="animate-spin mr-2" />
                                        <span className="text-xs font-semibold">Sonraki kayıtlar yükleniyor...</span>
                                    </>
                                )}
                            </div>
                        </td>
                    </tr>
                )}

                {!hasNextPage && (
                    <tr>
                        <td colSpan={COLUMN_COUNT} className="text-center py-4 text-slate-400 text-xs font-semibold">
                            Tüm kayıtlar listelendi.
                        </td>
                    </tr>
                )}
            </>
        );
    };

    // ==========================================
    // 6. EKRAN ÇİZİMİ (RENDER)
    // ==========================================
    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse text-sm whitespace-nowrap">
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
                            <th className="py-3 px-4 text-right align-middle bg-slate-50 border-b border-slate-200">
                                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Aksiyon</span>
                            </th>
                        </tr>
                    </thead>

                    <tbody
                      className={`divide-y divide-slate-100 text-slate-700 transition-opacity duration-150 ${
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