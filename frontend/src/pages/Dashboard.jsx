/**
 * Operasyon Panosu (Dashboard)
 * Sekme, filtre ve sıralama state'lerini merkezi olarak yönetir.
 * Veri çekimi useDashboardReservations (sonsuz liste) ve useDashboardCounts (sayaçlar) ile yapılır.
 * SoC: Bu dosya yalnızca UI state'i ve bileşen orkestrasyonundan sorumludur;
 * tablo render'ı ve sonsuz kaydırma ReservationTable içindedir.
 */

import { useState, useMemo } from 'react';
import toast from 'react-hot-toast';
import NewReservationModal from '../components/dashboard/NewReservationModal';
import ReservationTable, { flattenUniqueResults } from '../components/dashboard/ReservationTable';
import ReservationCardModal from '../components/dashboard/ReservationCardModal';
import RoomAssignmentModal from '../components/dashboard/RoomAssignmentModal';
import {
  useDashboardReservations,
  useDashboardCounts,
  useNightAudit,
  useSystemDate,
  useUpdateReservation,
} from '../hooks/useHotelData';
import useDebounce from '../hooks/useDebounce';
import {
  LogIn, LogOut, Users, RefreshCw, Plus, CalendarDays,
  Calendar, History, Ban, Database, CheckSquare, MoonStar, AlertTriangle, X,
} from 'lucide-react';
import { formatDate, parseMaskedDateToISO } from '../utils/formatters';

// ==========================================
// 0. SABİTLER & YARDIMCI FONKSİYONLAR
// ==========================================

// Arama kutularının başlangıç hali
const EMPTY_FILTERS = {
  guest: '',
  room: '',
  roomStatus: '',
  checkIn: '',
  checkOut: '',
  price: '',
  status: '',
  agency: '',
};

// UI sıralama anahtarı -> backend ordering whitelist alanı - Frontend'deki buton veya sütun isimleri ile backend'deki (veritabanındaki) gerçek sütun isimleri arasında bir köprü (çeviri) kurmak
const SORT_FIELDS = {
  guest: 'guest',
  room: 'room_number',
  roomStatus: 'room_status',
  checkIn: 'check_in_date',
  checkOut: 'check_out_date',
  price: 'balance',
  status: 'status',
  agency: 'agency',
};

// UI filtre anahtarı -> backend query parametresi / Sözlük: filtreleme verilerini taşıyan front-end state'indeki anahtarların, backend'in beklediği gerçek API parametre isimleriyle tam uyumlu olup olmadığını kontrol edip eşleştirir.
const API_FILTER_KEYS = {
  guest: 'guest',
  room: 'room',
  roomStatus: 'room_status',
  checkIn: 'check_in',
  checkOut: 'check_out',
  price: 'balance',
  status: 'status',
  agency: 'agency',
};

const DATE_FILTER_KEYS = new Set(['checkIn', 'checkOut']); // Bu Set, filtreleri paketlerken "Hangi alanların tarih filtresi olduğunu" saniyeler içinde ayırt edip, ona göre özel bir tarih işleminden geçirmek için kullandığımız akıllı bir kontrol listesidir!

const TABS = [
  { id: 'reservations', apiTab: 'reservations', label: 'Bekleyenler', icon: CalendarDays, countKey: null, baseColor: 'text-indigo-600', activeClass: 'bg-indigo-50 border-indigo-400 text-indigo-800' },
  { id: 'arrivals', apiTab: 'arrivals', label: 'Bugün Gelecekler', icon: LogIn, countKey: 'arrivals', baseColor: 'text-emerald-600', activeClass: 'bg-emerald-50 border-emerald-400 text-emerald-800' },
  { id: 'arrivedToday', apiTab: 'arrived_today', label: 'Gerçekleşen Girişler', icon: CheckSquare, countKey: 'arrived_today', baseColor: 'text-teal-600', activeClass: 'bg-teal-50 border-teal-400 text-teal-800' },
  { id: 'inHouse', apiTab: 'in_house', label: 'Konaklayanlar', icon: Users, countKey: 'in_house', baseColor: 'text-blue-600', activeClass: 'bg-blue-50 border-blue-400 text-blue-800' },
  { id: 'departures', apiTab: 'departures', label: 'Beklenen Çıkışlar', icon: LogOut, countKey: 'departures', baseColor: 'text-amber-600', activeClass: 'bg-amber-50 border-amber-400 text-amber-800' },
  { id: 'checkedOut', apiTab: 'checked_out', label: 'Ayrılanlar', icon: History, countKey: null, baseColor: 'text-slate-600', activeClass: 'bg-slate-50 border-slate-400 text-slate-800' },
  { id: 'cancelled', apiTab: 'cancelled', label: 'İptal / No-Show', icon: Ban, countKey: null, baseColor: 'text-rose-600', activeClass: 'bg-rose-50 border-rose-400 text-rose-800' },
  { id: 'allRecords', apiTab: 'all_records', label: 'Tüm Kayıtlar', icon: Database, countKey: null, baseColor: 'text-slate-400', activeClass: 'bg-slate-100 border-slate-300 text-slate-700' },
];

/** UI filtrelerini backend parametrelerine çevirir; boş ve yarım tarihleri atlar. */
const buildApiFilters = (filters) => {
  const params = {};
  Object.entries(API_FILTER_KEYS).forEach(([uiKey, apiKey]) => { // Önce API_FILTER_KEY kontrolü yapılıyor.
    const raw = (filters[uiKey] || '').trim();
    if (!raw) return;

    if (DATE_FILTER_KEYS.has(uiKey)) { // tarih filtre kontrolü yapılıyor.
      const iso = parseMaskedDateToISO(raw);
      if (iso) params[apiKey] = iso;
      return;
    }

    params[apiKey] = raw;
  });
  return params;
};

/** Sıralama state'ini backend ordering string'ine çevirir (örn. "-check_in_date"). */
const buildOrdering = ({ key, direction }) => {
  if (!key || !SORT_FIELDS[key]) return '';
  return `${direction === 'desc' ? '-' : ''}${SORT_FIELDS[key]}`;
};

// ==========================================
// 1. ANA BİLEŞEN
// ==========================================

const Dashboard = () => {
  // ==========================================
  // 1.1 YEREL DURUM (LOCAL STATE)
  // ==========================================
  const [activeTab, setActiveTab] = useState('arrivals');
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [sortConfig, setSortConfig] = useState({ key: null, direction: 'asc' });

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedReservationId, setSelectedReservationId] = useState(null);
  const [isReservationCardOpen, setIsReservationCardOpen] = useState(false);
  const [assignTargetReservation, setAssignTargetReservation] = useState(null);


  // ==========================================
  // 1.2 SUNUCU VERİLERİ (TANSTACK QUERY)
  // ==========================================
  const { data: systemDate, isLoading: isDateLoading } = useSystemDate();
  const { data: counts, isFetching: isCountsFetching } = useDashboardCounts();
  const { mutate: runNightAudit, isPending: isAuditPending } = useNightAudit();
  const { mutate: updateReservation } = useUpdateReservation(() => {
    setAssignTargetReservation(null);
  });

  const activeTabConfig = useMemo( // aktif sekmenin verisi eşleştirilir.
    () => TABS.find((tab) => tab.id === activeTab) || TABS[1],
    [activeTab]
  );

  const debouncedState = useDebounce(
  { activeTab, filters },
  300
  );

  const apiFilters = useMemo(() => {
    // Debounce edilmiş veri eski sekmeye aitse
    // filtre gönderme.
    if (debouncedState.activeTab !== activeTab) {
      return {};
  }

    return buildApiFilters(debouncedState.filters);
  }, [debouncedState, activeTab]);

  const ordering = useMemo(() => buildOrdering(sortConfig), [sortConfig]);

  const reservationsQuery = useDashboardReservations({
    tab: activeTabConfig.apiTab,
    filters: apiFilters,
    ordering,
    pageSize: 100,
  });

  // ==========================================
  // 1.3 TÜRETİLMİŞ DURUM (DERIVED STATE)
  // ==========================================
  // Sonsuz listedeki kayıtlar; açık kart her zaman canlı listeden türetilir
  const rows = useMemo(() => flattenUniqueResults(reservationsQuery.data), [reservationsQuery.data]);
  
  const totalCount = reservationsQuery.data?.pages?.[0]?.count ?? 0;

  const selectedReservation = useMemo( //state içindeki seçili rez'in verisini dönüyor
    () => rows.find((row) => row.id === selectedReservationId) || null,
    [rows, selectedReservationId]
  );

  const hasActiveFilters = Object.values(filters).some(Boolean);
  const isSyncing = reservationsQuery.isFetching || isCountsFetching;

  // ==========================================
  // 1.4 AKSİYON İŞLEYİCİLER (HANDLERS)
  // ==========================================
  const handleTabChange = (tabId) => {
    if (tabId === activeTab) return;

    
    // Sekmeler arası filtre/sıralama kalıntısı taşınmaz.
    setActiveTab(tabId);
    setFilters(EMPTY_FILTERS);
    setSortConfig({ key: null, direction: 'asc' });
  };

  const handleFilterChange = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleClearFilters = () => {
    setFilters(EMPTY_FILTERS);
  };

  const handleSort = (key) => {
    setSortConfig((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' }
    );
  };

  const handleRowDoubleClick = (reservation) => {
    setSelectedReservationId(reservation.id);
    setIsReservationCardOpen(true);
  };

  const handleNightAudit = () => {
    if (isAuditPending) return;

    toast.custom(
      (t) => (
        <div
        className={`mt-24 max-w-lg w-full bg-white shadow-2xl rounded-2xl pointer-events-auto border border-slate-200 ring-1 ring-slate-900/10 overflow-hidden transition-all duration-200 ${
          t.visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 -translate-y-2 scale-95'
        }`}
        >
          <div className="p-6 flex items-start gap-4">
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 shrink-0">
              <AlertTriangle size={24} />
            </div>

            <div className="flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-slate-800">
                  Gün Sonu (Night Audit) Onayı
                </h3>
                {systemDate && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-md bg-slate-100 text-slate-600">
                    {formatDate(systemDate)}
                  </span>
                )}
              </div>

              <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                Dünden kalan gelmemiş misafirler <strong className="text-rose-600">No-Show</strong> olarak işaretlenecek ve sistem günü bir sonraki güne atlayacaktır. Onaylıyor musunuz?
              </p>
            </div>
          </div>

          <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => toast.dismiss(t.id)}
              className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-200/70 rounded-lg transition cursor-pointer"
            >
              Vazgeç
            </button>
            <button
              type="button"
              onClick={() => {
                toast.dismiss(t.id);
                runNightAudit();
              }}
              className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-slate-800 hover:bg-slate-900 rounded-lg shadow-sm transition cursor-pointer"
            >
              <MoonStar size={16} />
              Onayla ve Başlat
            </button>
          </div>
        </div>
      ),
      {
        id: 'night-audit-confirm',
        duration: Infinity,
        position: 'top-center',
      }
    );
  };

  const handleQuickRoomAssign = (selectedRoomId) => {
    if (!assignTargetReservation) return;
    
    // Seçilen oda mevcut odayla aynıysa gereksiz API çağrısını önle
    if (String(assignTargetReservation.room_id || '') === String(selectedRoomId || '')) {
      setAssignTargetReservation(null);
      return;
    }

    updateReservation({
      id: assignTargetReservation.id,
      data: { room_id: selectedRoomId },
    });
  };
  
  // ==========================================
  // 1.5 EKRAN ÇİZİMİ (RENDER)
  // ==========================================
  return (
    <div className="space-y-6 max-w-7xl mx-auto md:p-6">
      {/* 1.5.1 Üst Bilgi (Header) ve Butonlar */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-800">Operasyon Panosu</h2>
          <div className="flex items-center gap-3 mt-1">
            <p className="text-sm text-slate-500">Günlük Resepsiyon Akışı</p>
            {isSyncing && (
              <span className="flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">
                <RefreshCw size={12} className="animate-spin" /> Eşitleniyor...
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 text-slate-700 px-3.5 py-2 rounded-lg text-xs font-semibold shadow-inner">
            <Calendar size={15} className="text-blue-600" />
            <span className="text-slate-500">Sistem Günü:</span>
            <span className="font-bold text-slate-900">
              {isDateLoading ? 'Yükleniyor...' : (systemDate ? formatDate(systemDate) : 'Belirsiz')}
            </span>
          </div>

          <button
            onClick={handleNightAudit}
            disabled={isAuditPending}
            className="flex items-center gap-2 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-400 text-white px-4 py-2.5 rounded-lg text-sm font-bold shadow-sm transition cursor-pointer"
            >
              {isAuditPending ? <RefreshCw size={18} className="animate-spin" /> : <MoonStar size={18} />}
              Gün Sonu Yap 
          </button>

          <button
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-lg text-sm font-semibold shadow-sm transition cursor-pointer"
          >
            <Plus size={18} /> Yeni Rezervasyon
          </button>
        </div>
      </div>

      {/* 1.5.2 Sekmeler (8 Kolonlu Grid) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          // Sayaç rozeti yalnızca 4 günlük operasyon sekmelerinde gösterilir.
          const badgeValue = tab.countKey ? (counts?.[tab.countKey] ?? 0) : null;

          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center justify-between p-4 rounded-xl border-2 transition-all text-left cursor-pointer ${
                isActive
                  ? tab.activeClass
                  : 'bg-white border-slate-200 hover:border-slate-300 text-slate-600 hover:shadow-sm'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className={`p-2 rounded-lg bg-white shadow-sm ${tab.baseColor}`}>
                  <Icon size={20} strokeWidth={2.5} />
                </div>
                <div>
                  <span className={`text-[11px] font-bold uppercase tracking-wider block mb-0.5 ${isActive ? tab.baseColor : 'text-slate-400'}`}>
                    {tab.label}
                  </span>
                  {badgeValue !== null && (
                    <span className="text-xl font-black">{badgeValue}</span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 1.5.3 Tablo Üst Bilgisi (Bağlamsal Sayaç) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-1">
        <p className="text-sm text-slate-500">
          Gösterilen:{' '}
          <span className="font-bold text-slate-800">{rows.length.toLocaleString('tr-TR')}</span>
          {' / '}
          <span className="font-bold text-slate-800">{totalCount.toLocaleString('tr-TR')}</span>
        </p>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={handleClearFilters}
            className="inline-flex items-center gap-1.5 self-start"
          >
            <X size={14} /> Filtreleri Temizle
          </button>
        )}
      </div>

      {/* 1.5.4 Tablo Bileşeni (Kontrollü filtre/sıralama + sonsuz kaydırma) */}
      <ReservationTable 
      query={reservationsQuery}
      filters={filters}
      onFilterChange={handleFilterChange}
      sortConfig={sortConfig}
      onSort={handleSort}
      onRowDoubleClick={handleRowDoubleClick}
      onOpenRoomAssign={setAssignTargetReservation}
      />

      {/* 1.5.5 Yeni Rezervasyon Modalı */}
      <NewReservationModal 
      isOpen={isModalOpen}
      onClose={() => setIsModalOpen(false)}
      />

      {/* 1.5.6 Rezervasyon Kartı Modalı (canlı listeden türetilir) */}
      {selectedReservation && (
        <ReservationCardModal 
          isOpen={isReservationCardOpen}
          onClose={() => {
            setIsReservationCardOpen(false);
            setSelectedReservationId(null);
          }}
          reservationData={selectedReservation}
        />
      )}

      {/* 1.5.7 Hızlı Oda Blokajı / Room Move Modal'ı */}
      {assignTargetReservation && (
        <RoomAssignmentModal
          isOpen={Boolean(assignTargetReservation)}
          onClose={() => setAssignTargetReservation(null)}
          onAssign={handleQuickRoomAssign}
          checkIn={assignTargetReservation.check_in_date}
          checkOut={assignTargetReservation.check_out_date}
          initialRoomId={assignTargetReservation.room_id}
          bookedRoomTypeCode={assignTargetReservation.booked_room_type_code}
          reservationStatus={assignTargetReservation.status}
        />
      )}
    </div>
  );
};

export default Dashboard;