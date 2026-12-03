/**
- Ön Büro Rezervasyon Tablosu
- Tamamen kontrollüdür: filtre ve sıralama state'i Dashboard'dadır, filtreleme backend'de yapılır.
- Sonsuz kaydırma: useInfiniteQuery sayfaları id bazlı tekilleştirilerek birleştirilir,
- alt sentinel IntersectionObserver ile görününce sonraki sayfa otomatik istenir.
 */

// ==========================================
// 1. İÇE AKTARIMLAR (IMPORTS)
// ==========================================
import { useEffect, useMemo, useRef } from 'react';
import { formatDate, maskDateInput } from '../../utils/formatters';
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

const COLUMN_COUNT = COLUMNS.length +1; // + Aksiyon

// ==========================================
// 3. YARDIMCI FONKSİYONLAR
// ==========================================

/**
- useInfiniteQuery verisindeki sayfaları tek listeye indirger.
- Canlı operasyonda sayfa kayması (OFFSET drift) aynı kaydı iki kez döndürebilir; id ile tekilleştirilir.
- Dashboard da bu fonksiyonu kullanır, böylece açık kart ile tablo aynı kaynaktan beslenir.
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

// ==========================================
// 4. YARDIMCI BİLEŞEN: SÜTUN BAŞLIĞI VE FİLTRE KUTUSU
// ==========================================
// DİKKAT: Bu bileşen ana bileşenin DIŞINDA tanımlanmalıdır.
// Aksi halde her render'da yeniden oluşur ve input klavye odağını kaybeder.
const SortableHeaderWithFilter = ({
  sortKey, label, filterKey, placeholder, align = 'left', isDate,
  filterValue, sortConfig, onSort, onFilterChange,
}) => {
    const isActive = sortConfig.key === sortKey;
    const hasFilterValue = Boolean(filterValue);
    const isCentered = align === 'center';

    const handleTextChange = (e) => {
        const value = isDate ? maskDateInput(e.target.value) : e.target.value;
        onFilterChange(filterKey, value);
    };

    const handleDateSelection = (e) => {
        const dateVal = e.target.value; // YYYY-MM-DD (native date picker)
        if (!dateVal) return;
        // formatDate: YYYY-MM-DD -> DD-MM-YYYY; filtre kutusu maskesi noktalı olduğu için ayırıcı değiştirilir
        onFilterChange(filterKey, formatDate(dateVal).replace(/-/g, '.'));
    };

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
            <div className="relative flex items-center">
                <span className="absolute inset-y-0 left-0 pl-2 flex items-center pointer-events-none text-slate-400">
                    <Search size={11} />
                </span>

                <input
                  type="text"
                  value={filterValue || ''}
                  onChange={handleTextChange}
                  placeholder={placeholder || (isDate ? 'GG.AA.YYYY' : 'Ara...')}
                  maxLength={isDate ? 10 : undefined}
                  className={`w-full bg-white border rounded px-2 pl-6 py-1 text-[11px] font-medium outline-none transition-all shadow-2xs
                    ${isCentered ? 'text-center' : 'text-left'}
                    ${hasFilterValue ? (isDate ? 'pr-10' : 'pr-6') : (isDate ? 'pr-6' : 'pr-2')}
                    ${hasFilterValue
                        ? 'border-blue-500 ring-1 ring-blue-500/20 text-blue-900 bg-blue-50/20'
                        : 'border-slate-300 text-slate-700 hover:border-slate-400 focus:border-blue-500 focus:ring-1 focus:ring-blue-500/20'}`}
                />
                
                {/* Tarih kolonunda takvim seçici */}
                {isDate && (
                    <div className={`absolute inset-y-0 flex items-center ${hasFilterValue ? 'right-5' : 'right-1'}`} title="Takvimden Seç">
                        <input
                          type="date"
                          onChange={handleDateSelection}
                          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                        />
                        <Calendar size={12} className="text-slate-400 hover:text-blue-600 pointer-events-none" />
                    </div>
                )}

                {/* Filtre temizleme */}
                {hasFilterValue && (
                    <button
                      type="button"
                      onClick={() => onFilterChange(filterKey, '')}
                      className="absolute inset-y-0 right-0 pr-1.5 flex items-center text-slate-400 hover:text-slate-600 cursor-pointer"
                      title="Temizle"
                    >
                        <X size={12} />
                    </button>
                )}
            </div>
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

    // Sayfaları birleştir + tekilleştir (memoize: yalnızca veri değişince yeniden hesaplanır.)
    const rows = useMemo(() => flattenUniqueResults(data), [data])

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
        // DİKKAT: canMoveAssignedRoom hesaplanıyor ama aşağıda hiçbir yerde kullanılmıyor.
        // Şu an item.room_number doluysa buton statüden bağımsız (IN_HOUSE, CHECKED_OUT dahil) her zaman tıklanabilir.
        // Room Move'u sadece RESERVED durumunda tıklanabilir yapmak mı istemiştin? Davranışı değiştirmeden bıraktım, karar sana ait.
        const canMoveAssignedRoom = item.status === 'RESERVED' && Boolean(item.room_number);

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
            // Oda durum ve blokaj kontrolleri
            const hasNoRoom = !item.room_id && !item.room;
            const roomStatus = item.room_status || item.room?.status;
            const isRoomDirtyOrInvalid = roomStatus && roomStatus !== 'VC'; // VC dışındaki her şey (VD, OC, OD, OOO) engellenir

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

    // Gövde içeriği: ilk yükleme, hata, boş sonuç, satırlar ve alt durum satırı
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

        // EKLENDİ: isError query'den alınıyordu ama hiç kontrol edilmiyordu, bu yüzden istek
        // hata verdiğinde de aşağıdaki "kayıt bulunamadı" satırı gösteriliyordu.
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