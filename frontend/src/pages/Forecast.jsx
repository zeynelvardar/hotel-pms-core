/**
 * Doluluk Tahmini (Occupancy Forecast) Sayfası
 * Otelin dinamik oda kapasitesine (OOO dahil) ve seçili oda tipine göre
 * gün bazlı doluluk oranlarını çift eksenli grafik ve detay tablosu olarak sunar.
 */

import { useState, useMemo, useEffect } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
  ReferenceLine,
} from 'recharts';
import {
  Calendar,
  CalendarRange,
  BedDouble,
  TrendingUp,
  Flame,
  Layers,
  Filter,
  RotateCcw,
  RefreshCw,
  AlertTriangle,
  Loader2,
  BarChart3,
} from 'lucide-react';
import {
  useOccupancyForecast,
  useRoomTypes,
  useSystemDate,
} from '../hooks/useHotelData';
import {
  getMonthBounds,
  addDaysISO,
  formatForecastDate,
} from '../utils/formatters';

// ==========================================
// 1. TEMA VE EŞİK KONFİGÜRASYONU (DRY)
// ==========================================

const PRESETS = [
  { key: 'currentMonth', label: 'Bu Ay' },
  { key: 'nextMonth', label: 'Gelecek Ay' },
  { key: 'next14Days', label: '14 Gün' },
  { key: 'next30Days', label: '30 Gün' },
];

// Grafik ve tablo renkleri brief token'larından alınır (hex yalnızca Recharts SVG için).
const CHART = {
  grid: '#E8E2D5',       // line
  axis: '#D8D0BF',       // line-strong
  tick: '#6B6355',       // ink-muted
  tickStrong: '#4B453B', // ink-soft
  threshold: '#B9AF9B',  // paper-400 (kesikli eşik)
  rateLine: '#8A6A3A',   // brass-600 (doluluk % çizgisi)
  cursor: '#F2EEE5',     // sunken
};

// PMS Doluluk Eşik Tonları (Tek Kaynak / Single Source of Truth)
// Yüksek doluluk kırmızı değildir; yalnızca overbooking bad ailesiyle işaretlenir.
const getOccupancyTheme = (rate) => {
  if (rate > 100) {
    return {
      label: 'Overbooking',
      barColor: '#6B6355',
      tone: 'bad',
      badgeClass: 'bg-bad-bg text-bad-fg border-bad-line',
      barBgClass: 'bg-bad-dot',
    };
  }
  if (rate >= 80) {
    return {
      label: 'Yüksek',
      barColor: '#1C1A17',
      tone: 'warn',
      badgeClass: 'bg-warn-bg text-warn-fg border-warn-line',
      barBgClass: 'bg-ink',
    };
  }
  if (rate >= 50) {
    return {
      label: 'Orta',
      barColor: '#6B6355',
      tone: 'quiet',
      badgeClass: 'bg-quiet-bg text-quiet-fg border-quiet-line',
      barBgClass: 'bg-paper-600',
    };
  }
  return {
    label: 'Müsait',
    barColor: '#B9AF9B',
    tone: 'ok',
    badgeClass: 'bg-ok-bg text-ok-fg border-ok-line',
    barBgClass: 'bg-paper-400',
  };
};

// ==========================================
// 2. ALT BİLEŞENLER (ANA BİLEŞEN DIŞINDA - PERFORMANS)
// ==========================================

const ForecastTooltip = ({ active, payload }) => {
  if (!active || !payload || !payload.length) return null;

  const day = payload[0].payload;
  const available = day.total_rooms - day.occupied_rooms;
  const theme = getOccupancyTheme(day.occupancy_rate);

  return (
    <div className="min-w-[210px] rounded-xl border border-line-strong bg-surface p-3.5 text-xs shadow-overlay">
      <div className="mb-2 flex items-center justify-between gap-3 border-b border-line pb-2">
        <span className="font-semibold text-ink">{day.dateInfo.fullFormatted}</span>
      </div>

      <div className="space-y-1.5 tabular-nums">
        <div className="flex items-center justify-between">
          <span className="text-ink-muted">Doluluk Oranı</span>
          <span className="font-semibold text-ink">%{day.occupancy_rate.toFixed(2)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-ink-muted">Dolu Oda</span>
          <span className="font-medium text-ink-soft">
            {day.occupied_rooms} / {day.total_rooms}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-ink-muted">Satılabilir Boş Oda</span>
          <span className={`font-medium ${available < 0 ? 'text-bad-fg' : 'text-ink-soft'}`}>
            {available < 0 ? `Overbooking (${Math.abs(available)})` : available}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between border-t border-line pt-1.5">
          <span className="text-ink-muted">Yoğunluk</span>
          <span className={`inline-flex items-center gap-1.5 rounded-md border px-1.5 py-px text-[11px] font-medium ${theme.badgeClass}`}>
            {theme.label}
          </span>
        </div>
      </div>
    </div>
  );
};

const KpiCard = ({ title, value, subtext, icon: Icon }) => (
  <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-surface p-5 shadow-card">
    <div className="min-w-0">
      <p className="truncate text-[11px] font-medium uppercase tracking-wider text-ink-muted">
        {title}
      </p>
      <p className="mt-1 truncate text-3xl font-semibold tabular-nums text-ink">{value}</p>
      {subtext && (
        <p className="mt-1 truncate text-xs text-ink-muted">{subtext}</p>
      )}
    </div>
    <div className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-sunken text-ink-muted">
      <Icon size={18} strokeWidth={1.75} />
    </div>
  </div>
);

// ==========================================
// 3. ANA SAYFA BİLEŞENİ (MAIN COMPONENT)
// ==========================================

const Forecast = () => {
  const { data: systemDate, isLoading: isSystemDateLoading } = useSystemDate();
  const { data: roomTypes, isLoading: isRoomTypesLoading } = useRoomTypes();

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState('');
  const [activePreset, setActivePreset] = useState('currentMonth');

  // Sistem günü geldiğinde varsayılan aralığı otel sistem ayının başı-sonu olarak sabitle
  useEffect(() => {
    if (systemDate && !startDate && !endDate) {
      const bounds = getMonthBounds(systemDate, 0);
      setStartDate(bounds.start);
      setEndDate(bounds.end);
    }
  }, [systemDate, startDate, endDate]);

  const isDateRangeInvalid = Boolean(startDate && endDate && startDate > endDate);

  const {
    data: rawForecast = [],
    isLoading: isForecastLoading,
    isFetching: isForecastFetching,
    isError,
    error,
    refetch,
  } = useOccupancyForecast(startDate, endDate, selectedRoomTypeId);

  // Grafik ve tablo için zenginleştirilmiş günlük kayıtlar (Single Pass Memo)
  const enrichedDays = useMemo(() => {
    if (!Array.isArray(rawForecast)) return [];
    return rawForecast.map((item) => ({
      ...item,
      available_rooms: item.total_rooms - item.occupied_rooms,
      dateInfo: formatForecastDate(item.date),
    }));
  }, [rawForecast]);

  // KPI Özet İstatistikleri (Backend'e ek sorgu atmadan mevcut seriden türetilir)
  const summaryStats = useMemo(() => {
    if (!enrichedDays.length) {
      return {
        avgOccupancy: 0,
        totalCapacity: 0,
        totalRoomNightsSold: 0,
        totalRoomNightsCapacity: 0,
        peakDay: null,
        overbookingDaysCount: 0,
      };
    }

    let totalSold = 0;
    let totalCapNights = 0;
    let peakDay = enrichedDays[0];
    let overbookingDaysCount = 0;

    for (const day of enrichedDays) {
      totalSold += day.occupied_rooms;
      totalCapNights += day.total_rooms;
      if (day.occupancy_rate > peakDay.occupancy_rate) {
        peakDay = day;
      }
      if (day.occupied_rooms > day.total_rooms) {
        overbookingDaysCount += 1;
      }
    }

    const avgOccupancy = totalCapNights > 0 ? (totalSold / totalCapNights) * 100 : 0;

    return {
      avgOccupancy,
      totalCapacity: enrichedDays[0].total_rooms,
      totalRoomNightsSold: totalSold,
      totalRoomNightsCapacity: totalCapNights,
      peakDay,
      overbookingDaysCount,
    };
  }, [enrichedDays]);

  // Grafik Y ekseni tavanı (Overbooking varsa %100'ün üzerine dinamik esner)
  const maxRateDomain = useMemo(() => {
    const peak = summaryStats.peakDay?.occupancy_rate || 0;
    return peak > 100 ? Math.ceil(peak / 10) * 10 : 100;
  }, [summaryStats.peakDay]);

  const selectedRoomTypeLabel = useMemo(() => {
    if (!selectedRoomTypeId || !roomTypes) return 'Tüm Otel (OOO Dahil)';
    const found = roomTypes.find((rt) => String(rt.id) === String(selectedRoomTypeId));
    return found ? `${found.name} (${found.code})` : 'Seçili Oda Tipi';
  }, [selectedRoomTypeId, roomTypes]);

  // ==========================================
  // 4. FİLTRE VE HIZLI ARALIK İŞLEYİCİLERİ
  // ==========================================

  const applyPreset = (presetKey) => {
    if (!systemDate) return;
    setActivePreset(presetKey);

    if (presetKey === 'currentMonth') {
      const { start, end } = getMonthBounds(systemDate, 0);
      setStartDate(start);
      setEndDate(end);
    } else if (presetKey === 'nextMonth') {
      const { start, end } = getMonthBounds(systemDate, 1);
      setStartDate(start);
      setEndDate(end);
    } else if (presetKey === 'next14Days') {
      setStartDate(systemDate);
      setEndDate(addDaysISO(systemDate, 13));
    } else if (presetKey === 'next30Days') {
      setStartDate(systemDate);
      setEndDate(addDaysISO(systemDate, 29));
    }
  };

  const handleManualDateChange = (field, value) => {
    setActivePreset('custom');
    if (field === 'start') setStartDate(value);
    if (field === 'end') setEndDate(value);
  };

  const handleResetFilters = () => {
    setSelectedRoomTypeId('');
    applyPreset('currentMonth');
  };

  const isInitialLoading = (isSystemDateLoading || isForecastLoading) && enrichedDays.length === 0;

  // Tarih ve oda tipi kontrolleri ortak alan stilini kullanır (brief: h-10, border-control, mürekkep focus)
  const dateInputClass = `h-10 w-full rounded-lg border bg-surface px-3 text-sm font-medium tabular-nums text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink ${
    isDateRangeInvalid ? 'border-bad-dot ring-1 ring-bad-dot/30' : 'border-control'
  }`;

  // ==========================================
  // 5. EKRAN ÇİZİMİ (RENDER)
  // ==========================================

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* 5.1 ÜST BAŞLIK VE FİLTRE ÇUBUĞU */}
      <div className="space-y-4 rounded-xl border border-line bg-surface p-5 shadow-card">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-2xl font-semibold tracking-tight text-ink">
                Doluluk Tahmini (Forecast)
              </h2>
              {isForecastFetching && !isInitialLoading && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-info-line bg-info-bg px-2 py-0.5 text-xs font-medium text-info-fg">
                  <RefreshCw size={12} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> Güncelleniyor...
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-muted">
              Kapsam: <strong className="font-medium text-ink-soft">{selectedRoomTypeLabel}</strong>
              {systemDate && (
                <span className="ml-2 text-ink-faint">
                  • Sistem Günü: <span className="tabular-nums">{formatForecastDate(systemDate).tableDate}</span>
                </span>
              )}
            </p>
          </div>

          {/* Hızlı Tarih Ön Ayarları (sunken sarmalayıcı, aktif beyaz yüzey) */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-sunken p-1">
            {PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => applyPreset(preset.key)}
                disabled={!systemDate}
                className={`inline-flex h-8 items-center rounded-md px-3 text-xs font-medium transition duration-150 motion-reduce:transition-none cursor-pointer disabled:cursor-not-allowed disabled:text-paper-500 ${
                  activePreset === preset.key
                    ? 'bg-surface text-ink shadow-card'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Detaylı Filtreler: Başlangıç, Bitiş ve Oda Tipi */}
        <div className="grid grid-cols-1 items-end gap-3 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-ink-muted">
              Başlangıç Tarihi
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => handleManualDateChange('start', e.target.value)}
              className={dateInputClass}
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-ink-muted">
              Bitiş Tarihi
            </label>
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => handleManualDateChange('end', e.target.value)}
              className={dateInputClass}
            />
          </div>

          <div>
            <label className="mb-1.5 flex items-center gap-1 text-xs font-medium text-ink-muted">
              <Filter size={12} strokeWidth={1.75} /> Oda Tipi Filtresi
            </label>
            <select
              value={selectedRoomTypeId}
              onChange={(e) => setSelectedRoomTypeId(e.target.value)}
              disabled={isRoomTypesLoading}
              className="h-10 w-full rounded-lg border border-control bg-surface px-3 text-sm font-medium text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500"
            >
              <option value="">Tüm Oda Tipleri (Genel Otel)</option>
              {roomTypes?.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.name} ({rt.code})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken cursor-pointer"
            >
              <RotateCcw size={15} strokeWidth={1.75} /> Filtreleri Sıfırla
            </button>
          </div>
        </div>

        {isDateRangeInvalid && (
          <div className="flex items-center gap-2 rounded-lg border border-bad-line bg-bad-bg px-3.5 py-2.5 text-xs font-medium text-bad-fg">
            <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
            Başlangıç tarihi, bitiş tarihinden büyük olamaz. Lütfen geçerli bir tarih aralığı seçin.
          </div>
        )}
      </div>

      {/* 5.2 OVERBOOKING UYARI ŞERİDİ (VARSA) */}
      {summaryStats.overbookingDaysCount > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-bad-line bg-bad-bg px-4 py-3 text-sm text-bad-fg">
          <AlertTriangle size={16} strokeWidth={1.75} className="shrink-0" />
          <span>
            Seçili aralıkta <strong className="font-semibold">{summaryStats.overbookingDaysCount} gün</strong> için kapasite aşımı (Overbooking) tespit edildi. Lütfen blokaj havuzunu ve oda tipi dağılımını kontrol edin.
          </span>
        </div>
      )}

      {/* 5.3 KPI ÖZET KARTLARI */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Ortalama Doluluk"
          value={`%${summaryStats.avgOccupancy.toFixed(1)}`}
          subtext={`${enrichedDays.length} günlük dönem ortalaması`}
          icon={TrendingUp}
        />
        <KpiCard
          title="Toplam Kapasite"
          value={`${summaryStats.totalCapacity} Oda`}
          subtext="Aktif fiziksel envanter (OOO dahil)"
          icon={BedDouble}
        />
        <KpiCard
          title="En Yoğun Gün (Pik)"
          value={
            summaryStats.peakDay
              ? `%${summaryStats.peakDay.occupancy_rate.toFixed(1)}`
              : '—'
          }
          subtext={
            summaryStats.peakDay
              ? `${summaryStats.peakDay.dateInfo.tableDate} (${summaryStats.peakDay.occupied_rooms} oda)`
              : 'Veri yok'
          }
          icon={Flame}
        />
        <KpiCard
          title="Toplam Oda / Gece"
          value={`${summaryStats.totalRoomNightsSold} / ${summaryStats.totalRoomNightsCapacity}`}
          subtext={`Satılabilir boş gece: ${Math.max(
            0,
            summaryStats.totalRoomNightsCapacity - summaryStats.totalRoomNightsSold
          )}`}
          icon={Layers}
        />
      </div>

      {/* 5.4 GRAFİK ALANI (ÇİFT EKSENLİ COMPOSED CHART) */}
      <div className="rounded-xl border border-line bg-surface p-6 shadow-card">
        <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-lg font-semibold text-ink">
              <BarChart3 size={17} strokeWidth={1.75} className="text-ink-muted" />
              Günlük Doluluk Grafiği
            </h3>
            <p className="mt-0.5 text-xs text-ink-muted">
              Çubuklar satılan oda sayısını (Sol Eksen), koyu çizgi doluluk yüzdesini (Sağ Eksen) gösterir.
            </p>
          </div>

          {/* Eşik göstergesi (renk + metin birlikte) */}
          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-soft">
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-paper-400" /> %0–49 Müsait
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-paper-600" /> %50–79 Orta
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-ink" /> %80–100 Yüksek
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-bad-dot" /> Overbooking
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-brass-600" /> Doluluk (%)
            </span>
          </div>
        </div>

        {isInitialLoading ? (
          <div className="flex h-[340px] flex-col items-center justify-center text-ink-muted">
            <Loader2 size={24} strokeWidth={1.75} className="mb-3 animate-spin motion-reduce:animate-none text-ink-faint" />
            <span className="text-sm">Forecast verileri hesaplanıyor...</span>
          </div>
        ) : isError ? (
          <div className="flex h-[340px] flex-col items-center justify-center p-6 text-center">
            <AlertTriangle size={28} strokeWidth={1.75} className="mb-2 text-bad-fg" />
            <p className="text-sm font-medium text-ink">
              Forecast verisi yüklenirken bir hata oluştu.
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {error?.response?.data?.detail || 'Sunucu bağlantısını kontrol edip tekrar deneyin.'}
            </p>
            <button
              type="button"
              onClick={() => refetch()}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 cursor-pointer"
            >
              Tekrar Dene
            </button>
          </div>
        ) : enrichedDays.length === 0 ? (
          <div className="flex h-[340px] flex-col items-center justify-center p-6 text-center text-ink-muted">
            <CalendarRange size={34} strokeWidth={1.5} className="mb-3 text-ink-faint" />
            <p className="text-sm font-medium text-ink-soft">
              Gösterilecek oda envanteri bulunamadı.
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              Seçili oda tipine ait aktif oda tanımlı olmayabilir.
            </p>
          </div>
        ) : (
          <div
            className={`h-[360px] w-full transition-opacity duration-200 motion-reduce:transition-none ${
              isForecastFetching ? 'opacity-60' : 'opacity-100'
            }`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={enrichedDays}
                margin={{ top: 10, right: 12, left: -12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={CHART.grid} />
                <XAxis
                  dataKey="dateInfo.shortAxis"
                  tick={{ fontSize: 11, fill: CHART.tick }}
                  axisLine={{ stroke: CHART.axis }}
                  tickLine={false}
                  minTickGap={14}
                />
                <YAxis
                  yAxisId="rooms"
                  orientation="left"
                  allowDecimals={false}
                  domain={[0, Math.max(summaryStats.totalCapacity, 1)]}
                  tick={{ fontSize: 11, fill: CHART.tick }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="rate"
                  orientation="right"
                  domain={[0, maxRateDomain]}
                  tickFormatter={(val) => `%${val}`}
                  tick={{ fontSize: 11, fill: CHART.tickStrong }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ForecastTooltip />} cursor={{ fill: CHART.cursor }} />

                {/* %80 Yüksek Doluluk Eşik Çizgisi (kesikli, sakin) */}
                <ReferenceLine
                  yAxisId="rate"
                  y={80}
                  stroke={CHART.threshold}
                  strokeDasharray="4 4"
                />

                <Bar
                  yAxisId="rooms"
                  dataKey="occupied_rooms"
                  name="Dolu Oda"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={34}
                >
                  {enrichedDays.map((entry) => (
                    <Cell
                      key={entry.date}
                      fill={getOccupancyTheme(entry.occupancy_rate).barColor}
                    />
                  ))}
                </Bar>

                <Line
                  yAxisId="rate"
                  type="monotone"
                  dataKey="occupancy_rate"
                  name="Doluluk (%)"
                  stroke={CHART.rateLine}
                  strokeWidth={2}
                  dot={{ r: 3, fill: CHART.rateLine, strokeWidth: 0 }}
                  activeDot={{ r: 5, fill: CHART.rateLine, stroke: '#FFFFFF', strokeWidth: 2 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* 5.5 GÜNLÜK DETAY TABLOSU */}
      {enrichedDays.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Calendar size={15} strokeWidth={1.75} className="text-ink-muted" />
              Günlük Doluluk Dökümü ({enrichedDays.length} Gün)
            </h3>
            <span className="text-xs text-ink-faint">
              Çıkış (Check-out) günleri doluluğa dahil edilmez
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse whitespace-nowrap text-left text-sm text-ink">
              <thead>
                <tr className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  <th className="px-5 py-3 font-medium">Tarih</th>
                  <th className="px-4 py-3 text-right font-medium">Toplam Kapasite</th>
                  <th className="px-4 py-3 text-right font-medium">Dolu Oda</th>
                  <th className="px-4 py-3 text-right font-medium">Boş Oda</th>
                  <th className="w-64 px-5 py-3 font-medium">Doluluk Oranı</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {enrichedDays.map((day) => {
                  const isSystemToday = day.date === systemDate;
                  const theme = getOccupancyTheme(day.occupancy_rate);
                  const isOverbooked = day.available_rooms < 0;

                  return (
                    <tr
                      key={day.date}
                      className={`h-14 transition duration-150 motion-reduce:transition-none hover:bg-canvas ${
                        isSystemToday ? 'bg-canvas' : ''
                      }`}
                    >
                      {/* TARİH & GÜN */}
                      <td className="px-5">
                        <div className="flex items-center gap-2.5">
                          <span className="font-medium tabular-nums text-ink">
                            {day.dateInfo.tableDate}
                          </span>
                          <span
                            className={`rounded-md border px-1.5 py-px text-[11px] font-medium ${
                              day.dateInfo.isWeekend
                                ? 'border-line-strong bg-paper-100 text-ink-soft'
                                : 'border-line bg-surface text-ink-muted'
                            }`}
                          >
                            {day.dateInfo.weekdayShort}
                          </span>
                          {isSystemToday && (
                            <span className="inline-flex items-center rounded-md border border-brass-600/40 bg-surface px-1.5 py-px text-[11px] font-medium text-brass-600">
                              Sistem Günü
                            </span>
                          )}
                        </div>
                      </td>

                      {/* TOPLAM KAPASİTE */}
                      <td className="px-4 text-right tabular-nums text-ink-muted">
                        {day.total_rooms}
                      </td>

                      {/* DOLU ODA */}
                      <td className="px-4 text-right font-medium tabular-nums text-ink">
                        {day.occupied_rooms}
                      </td>

                      {/* BOŞ ODA / OVERBOOKING */}
                      <td className="px-4 text-right tabular-nums">
                        {isOverbooked ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-bad-line bg-bad-bg px-2 py-0.5 text-xs font-medium text-bad-fg">
                            <AlertTriangle size={11} strokeWidth={1.75} /> {day.available_rooms}
                          </span>
                        ) : (
                          <span className={`font-medium ${day.available_rooms === 0 ? 'text-ink-faint' : 'text-ink-soft'}`}>
                            {day.available_rooms}
                          </span>
                        )}
                      </td>

                      {/* DOLULUK ORANI + PROGRESS BAR */}
                      <td className="px-5">
                        <div className="flex items-center gap-3">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
                            <div
                              className={`h-full rounded-full transition-all duration-300 motion-reduce:transition-none ${theme.barBgClass}`}
                              style={{ width: `${Math.min(day.occupancy_rate, 100)}%` }}
                            />
                          </div>
                          <span
                            className={`inline-flex min-w-[68px] items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums ${theme.badgeClass}`}
                          >
                            %{day.occupancy_rate.toFixed(1)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default Forecast;
