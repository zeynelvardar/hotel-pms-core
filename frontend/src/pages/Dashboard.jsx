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

// Sekmeler tek tip KPI kartıdır; renk yerine seçili durum (mürekkep kenarlık + ikon zemini) kullanılır.
const TABS = [
  { id: 'reservations', apiTab: 'reservations', label: 'Bekleyenler', icon: CalendarDays, countKey: null },
  { id: 'arrivals', apiTab: 'arrivals', label: 'Bugün Gelecekler', icon: LogIn, countKey: 'arrivals' },
  { id: 'arrivedToday', apiTab: 'arrived_today', label: 'Gerçekleşen Girişler', icon: CheckSquare, countKey: 'arrived_today' },
  { id: 'inHouse', apiTab: 'in_house', label: 'Konaklayanlar', icon: Users, countKey: 'in_house' },
  { id: 'departures', apiTab: 'departures', label: 'Beklenen Çıkışlar', icon: LogOut, countKey: 'departures' },
  { id: 'checkedOut', apiTab: 'checked_out', label: 'Ayrılanlar', icon: History, countKey: null },
  { id: 'cancelled', apiTab: 'cancelled', label: 'İptal / No-Show', icon: Ban, countKey: null },
  { id: 'allRecords', apiTab: 'all_records', label: 'Tüm Kayıtlar', icon: Database, countKey: null },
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
          className={`mt-24 w-full max-w-lg pointer-events-auto overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay transition duration-150 motion-reduce:transition-none ${
            t.visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 -translate-y-2 scale-95'
          }`}
        >
          <div className="flex items-start gap-4 px-6 py-6">
            <div className="shrink-0 rounded-xl border border-warn-line bg-warn-bg p-3 text-warn-fg">
              <AlertTriangle size={20} strokeWidth={1.75} />
            </div>

            <div className="flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-ink">
                  Gün Sonu (Night Audit) Onayı
                </h3>
                {systemDate && (
                  <span className="inline-flex items-center rounded-md border border-quiet-line bg-quiet-bg px-2 py-0.5 text-xs font-medium tabular-nums text-quiet-fg">
                    {formatDate(systemDate)}
                  </span>
                )}
              </div>

              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                Dünden kalan gelmemiş misafirler <strong className="font-medium text-bad-fg">No-Show</strong> olarak işaretlenecek ve sistem günü bir sonraki güne atlayacaktır. Onaylıyor musunuz?
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-line bg-canvas px-6 py-4">
            <button
              type="button"
              onClick={() => toast.dismiss(t.id)}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium text-ink-soft transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
            >
              Vazgeç
            </button>
            <button
              type="button"
              onClick={() => {
                toast.dismiss(t.id);
                runNightAudit();
              }}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 hover:bg-paper-800 motion-reduce:transition-none cursor-pointer"
            >
              <MoonStar size={16} strokeWidth={1.75} />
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
    <div className="mx-auto max-w-7xl space-y-6">
      {/* 1.5.1 Üst Bilgi (Header) ve Butonlar */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-ink">Operasyon Panosu</h2>
          <div className="mt-1 flex items-center gap-3">
            <p className="text-sm text-ink-muted">Günlük Resepsiyon Akışı</p>
            {isSyncing && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-info-line bg-info-bg px-2 py-0.5 text-xs font-medium text-info-fg">
                <RefreshCw size={12} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> Eşitleniyor...
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-sunken px-3 text-xs">
            <Calendar size={15} strokeWidth={1.75} className="text-ink-muted" />
            <span className="text-ink-muted">Sistem Günü:</span>
            <span className="font-semibold tabular-nums text-ink">
              {isDateLoading ? 'Yükleniyor...' : (systemDate ? formatDate(systemDate) : 'Belirsiz')}
            </span>
          </div>

          <button
            type="button"
            onClick={handleNightAudit}
            disabled={isAuditPending}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 hover:bg-sunken disabled:cursor-not-allowed disabled:border-transparent disabled:bg-paper-200 disabled:text-paper-500 motion-reduce:transition-none cursor-pointer"
          >
            {isAuditPending ? <RefreshCw size={16} strokeWidth={1.75} className="animate-spin" /> : <MoonStar size={16} strokeWidth={1.75} />}
            Gün Sonu Yap
          </button>

          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 hover:bg-paper-800 motion-reduce:transition-none cursor-pointer"
          >
            <Plus size={16} strokeWidth={1.75} /> Yeni Rezervasyon
          </button>
        </div>
      </div>

      {/* 1.5.2 Sekmeler (KPI kartları) */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          // Sayaç rozeti yalnızca 4 günlük operasyon sekmelerinde gösterilir.
          const badgeValue = tab.countKey ? (counts?.[tab.countKey] ?? 0) : null;

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center justify-between rounded-xl border p-5 text-left transition duration-150 motion-reduce:transition-none cursor-pointer ${
                isActive
                  ? 'border-ink bg-surface ring-1 ring-ink'
                  : 'border-line bg-surface shadow-card hover:border-line-strong'
              }`}
            >
              <div className="flex items-center gap-3">
                <div className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg ${
                  isActive ? 'bg-ink text-paper-50' : 'border border-line bg-sunken text-ink-muted'
                }`}>
                  <Icon size={18} strokeWidth={1.75} />
                </div>
                <div>
                  <span className={`mb-0.5 block text-[11px] font-medium uppercase tracking-wider ${isActive ? 'text-ink' : 'text-ink-muted'}`}>
                    {tab.label}
                  </span>
                  {badgeValue !== null && (
                    <span className={`text-3xl font-semibold tabular-nums ${badgeValue === 0 ? 'text-ink-faint' : 'text-ink'}`}>
                      {badgeValue}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 1.5.3 Tablo Üst Bilgisi (Bağlamsal Sayaç) */}
      <div className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-ink-muted">
          Gösterilen:{' '}
          <span className="font-semibold tabular-nums text-ink">{rows.length.toLocaleString('tr-TR')}</span>
          {' / '}
          <span className="font-semibold tabular-nums text-ink">{totalCount.toLocaleString('tr-TR')}</span>
        </p>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={handleClearFilters}
            className="inline-flex h-8 items-center gap-1.5 self-start rounded-lg px-2.5 text-sm font-medium text-ink-soft transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
          >
            <X size={14} strokeWidth={1.75} /> Filtreleri Temizle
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
