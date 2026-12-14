/**
 * Occupancy Forecast page.
 * Presents day-by-day occupancy rates, based on the hotel's dynamic room capacity (including OOO)
 * and the selected room type, as a dual-axis chart and a detail table.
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
// 1. THEME AND THRESHOLD CONFIGURATION (DRY)
// ==========================================

const PRESETS = [
  { key: 'currentMonth', label: 'This Month' },
  { key: 'nextMonth', label: 'Next Month' },
  { key: 'next14Days', label: '14 Days' },
  { key: 'next30Days', label: '30 Days' },
];

// Chart and table colors come from the brief tokens (hex is used only for Recharts SVG).
const CHART = {
  grid: '#E8E2D5',       // line
  axis: '#D8D0BF',       // line-strong
  tick: '#6B6355',       // ink-muted
  tickStrong: '#4B453B', // ink-soft
  threshold: '#B9AF9B',  // paper-400 (dashed threshold)
  rateLine: '#8A6A3A',   // brass-600 (occupancy % line)
  cursor: '#F2EEE5',     // sunken
};

// PMS occupancy threshold tones (Single Source of Truth)
// High occupancy is not red; only overbooking is marked with the bad family.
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
      label: 'High',
      barColor: '#1C1A17',
      tone: 'warn',
      badgeClass: 'bg-warn-bg text-warn-fg border-warn-line',
      barBgClass: 'bg-ink',
    };
  }
  if (rate >= 50) {
    return {
      label: 'Moderate',
      barColor: '#6B6355',
      tone: 'quiet',
      badgeClass: 'bg-quiet-bg text-quiet-fg border-quiet-line',
      barBgClass: 'bg-paper-600',
    };
  }
  return {
    label: 'Available',
    barColor: '#B9AF9B',
    tone: 'ok',
    badgeClass: 'bg-ok-bg text-ok-fg border-ok-line',
    barBgClass: 'bg-paper-400',
  };
};

// ==========================================
// 2. SUB-COMPONENTS (OUTSIDE THE MAIN COMPONENT - PERFORMANCE)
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
          <span className="text-ink-muted">Occupancy Rate</span>
          <span className="font-semibold text-ink">{day.occupancy_rate.toFixed(2)}%</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-ink-muted">Occupied Rooms</span>
          <span className="font-medium text-ink-soft">
            {day.occupied_rooms} / {day.total_rooms}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-ink-muted">Sellable Vacant Rooms</span>
          <span className={`font-medium ${available < 0 ? 'text-bad-fg' : 'text-ink-soft'}`}>
            {available < 0 ? `Overbooking (${Math.abs(available)})` : available}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between border-t border-line pt-1.5">
          <span className="text-ink-muted">Density</span>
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
// 3. MAIN PAGE COMPONENT
// ==========================================

const Forecast = () => {
  const { data: systemDate, isLoading: isSystemDateLoading } = useSystemDate();
  const { data: roomTypes, isLoading: isRoomTypesLoading } = useRoomTypes();

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [selectedRoomTypeId, setSelectedRoomTypeId] = useState('');
  const [activePreset, setActivePreset] = useState('currentMonth');

  // Once the system date is available, pin the default range to the start and end of the hotel system's month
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

  // Enriched daily records for the chart and table (single-pass memo)
  const enrichedDays = useMemo(() => {
    if (!Array.isArray(rawForecast)) return [];
    return rawForecast.map((item) => ({
      ...item,
      available_rooms: item.total_rooms - item.occupied_rooms,
      dateInfo: formatForecastDate(item.date),
    }));
  }, [rawForecast]);

  // KPI summary statistics (derived from the existing series without an extra backend query)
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

  // Chart Y-axis ceiling (dynamically stretches above 100% when overbooking exists)
  const maxRateDomain = useMemo(() => {
    const peak = summaryStats.peakDay?.occupancy_rate || 0;
    return peak > 100 ? Math.ceil(peak / 10) * 10 : 100;
  }, [summaryStats.peakDay]);

  const selectedRoomTypeLabel = useMemo(() => {
    if (!selectedRoomTypeId || !roomTypes) return 'Entire Hotel (incl. OOO)';
    const found = roomTypes.find((rt) => String(rt.id) === String(selectedRoomTypeId));
    return found ? `${found.name} (${found.code})` : 'Selected Room Type';
  }, [selectedRoomTypeId, roomTypes]);

  // ==========================================
  // 4. FILTER AND QUICK-RANGE HANDLERS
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

  // Date and room type controls share the common field style (brief: h-10, border-control, ink focus)
  const dateInputClass = `h-10 w-full rounded-lg border bg-surface px-3 text-sm font-medium tabular-nums text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink ${
    isDateRangeInvalid ? 'border-bad-dot ring-1 ring-bad-dot/30' : 'border-control'
  }`;

  // ==========================================
  // 5. SCREEN RENDER
  // ==========================================

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* 5.1 HEADER AND FILTER BAR */}
      <div className="space-y-4 rounded-xl border border-line bg-surface p-5 shadow-card">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-2xl font-semibold tracking-tight text-ink">
                Occupancy Forecast
              </h2>
              {isForecastFetching && !isInitialLoading && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-info-line bg-info-bg px-2 py-0.5 text-xs font-medium text-info-fg">
                  <RefreshCw size={12} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" /> Updating...
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-muted">
              Scope: <strong className="font-medium text-ink-soft">{selectedRoomTypeLabel}</strong>
              {systemDate && (
                <span className="ml-2 text-ink-faint">
                  • System Date: <span className="tabular-nums">{formatForecastDate(systemDate).tableDate}</span>
                </span>
              )}
            </p>
          </div>

          {/* Quick date presets (sunken wrapper, active white surface) */}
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

        {/* Detailed filters: Start, End, and Room Type */}
        <div className="grid grid-cols-1 items-end gap-3 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-ink-muted">
              Start Date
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
              End Date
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
              <Filter size={12} strokeWidth={1.75} /> Room Type Filter
            </label>
            <select
              value={selectedRoomTypeId}
              onChange={(e) => setSelectedRoomTypeId(e.target.value)}
              disabled={isRoomTypesLoading}
              className="h-10 w-full rounded-lg border border-control bg-surface px-3 text-sm font-medium text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500"
            >
              <option value="">All Room Types (Entire Hotel)</option>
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
              <RotateCcw size={15} strokeWidth={1.75} /> Reset Filters
            </button>
          </div>
        </div>

        {isDateRangeInvalid && (
          <div className="flex items-center gap-2 rounded-lg border border-bad-line bg-bad-bg px-3.5 py-2.5 text-xs font-medium text-bad-fg">
            <AlertTriangle size={14} strokeWidth={1.75} className="shrink-0" />
            The start date cannot be later than the end date. Please select a valid date range.
          </div>
        )}
      </div>

      {/* 5.2 OVERBOOKING WARNING BANNER (IF ANY) */}
      {summaryStats.overbookingDaysCount > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-bad-line bg-bad-bg px-4 py-3 text-sm text-bad-fg">
          <AlertTriangle size={16} strokeWidth={1.75} className="shrink-0" />
          <span>
            Capacity overflow (overbooking) was detected for <strong className="font-semibold">{summaryStats.overbookingDaysCount} day(s)</strong> in the selected range. Please review the room block pool and room type distribution.
          </span>
        </div>
      )}

      {/* 5.3 KPI SUMMARY CARDS */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          title="Average Occupancy"
          value={`${summaryStats.avgOccupancy.toFixed(1)}%`}
          subtext={`${enrichedDays.length}-day period average`}
          icon={TrendingUp}
        />
        <KpiCard
          title="Total Capacity"
          value={`${summaryStats.totalCapacity} Rooms`}
          subtext="Active physical inventory (incl. OOO)"
          icon={BedDouble}
        />
        <KpiCard
          title="Peak Day"
          value={
            summaryStats.peakDay
              ? `${summaryStats.peakDay.occupancy_rate.toFixed(1)}%`
              : '—'
          }
          subtext={
            summaryStats.peakDay
              ? `${summaryStats.peakDay.dateInfo.tableDate} (${summaryStats.peakDay.occupied_rooms} rooms)`
              : 'No data'
          }
          icon={Flame}
        />
        <KpiCard
          title="Total Room Nights"
          value={`${summaryStats.totalRoomNightsSold} / ${summaryStats.totalRoomNightsCapacity}`}
          subtext={`Sellable vacant nights: ${Math.max(
            0,
            summaryStats.totalRoomNightsCapacity - summaryStats.totalRoomNightsSold
          )}`}
          icon={Layers}
        />
      </div>

      {/* 5.4 CHART AREA (DUAL-AXIS COMPOSED CHART) */}
      <div className="rounded-xl border border-line bg-surface p-6 shadow-card">
        <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-lg font-semibold text-ink">
              <BarChart3 size={17} strokeWidth={1.75} className="text-ink-muted" />
              Daily Occupancy Chart
            </h3>
            <p className="mt-0.5 text-xs text-ink-muted">
              Bars show the number of rooms sold (left axis); the dark line shows the occupancy percentage (right axis).
            </p>
          </div>

          {/* Threshold legend (color + text together) */}
          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-soft">
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-paper-400" /> 0–49% Available
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-paper-600" /> 50–79% Moderate
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-ink" /> 80–100% High
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-bad-dot" /> Overbooking
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-brass-600" /> Occupancy (%)
            </span>
          </div>
        </div>

        {isInitialLoading ? (
          <div className="flex h-[340px] flex-col items-center justify-center text-ink-muted">
            <Loader2 size={24} strokeWidth={1.75} className="mb-3 animate-spin motion-reduce:animate-none text-ink-faint" />
            <span className="text-sm">Calculating forecast data...</span>
          </div>
        ) : isError ? (
          <div className="flex h-[340px] flex-col items-center justify-center p-6 text-center">
            <AlertTriangle size={28} strokeWidth={1.75} className="mb-2 text-bad-fg" />
            <p className="text-sm font-medium text-ink">
              An error occurred while loading forecast data.
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {error?.response?.data?.detail || 'Please check the server connection and try again.'}
            </p>
            <button
              type="button"
              onClick={() => refetch()}
              className="mt-4 inline-flex h-9 items-center justify-center rounded-lg bg-ink px-4 text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 cursor-pointer"
            >
              Try Again
            </button>
          </div>
        ) : enrichedDays.length === 0 ? (
          <div className="flex h-[340px] flex-col items-center justify-center p-6 text-center text-ink-muted">
            <CalendarRange size={34} strokeWidth={1.5} className="mb-3 text-ink-faint" />
            <p className="text-sm font-medium text-ink-soft">
              No room inventory found to display.
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              There may be no active rooms defined for the selected room type.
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
                  tickFormatter={(val) => `${val}%`}
                  tick={{ fontSize: 11, fill: CHART.tickStrong }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<ForecastTooltip />} cursor={{ fill: CHART.cursor }} />

                {/* 80% High Occupancy threshold line (dashed, subtle) */}
                <ReferenceLine
                  yAxisId="rate"
                  y={80}
                  stroke={CHART.threshold}
                  strokeDasharray="4 4"
                />

                <Bar
                  yAxisId="rooms"
                  dataKey="occupied_rooms"
                  name="Occupied Rooms"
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
                  name="Occupancy (%)"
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

      {/* 5.5 DAILY DETAIL TABLE */}
      {enrichedDays.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Calendar size={15} strokeWidth={1.75} className="text-ink-muted" />
              Daily Occupancy Breakdown ({enrichedDays.length} Days)
            </h3>
            <span className="text-xs text-ink-faint">
              Check-out days are excluded from occupancy
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse whitespace-nowrap text-left text-sm text-ink">
              <thead>
                <tr className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 text-right font-medium">Total Capacity</th>
                  <th className="px-4 py-3 text-right font-medium">Occupied Rooms</th>
                  <th className="px-4 py-3 text-right font-medium">Vacant Rooms</th>
                  <th className="w-64 px-5 py-3 font-medium">Occupancy Rate</th>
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
                      {/* DATE & DAY */}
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
                              System Date
                            </span>
                          )}
                        </div>
                      </td>

                      {/* TOTAL CAPACITY */}
                      <td className="px-4 text-right tabular-nums text-ink-muted">
                        {day.total_rooms}
                      </td>

                      {/* OCCUPIED ROOMS */}
                      <td className="px-4 text-right font-medium tabular-nums text-ink">
                        {day.occupied_rooms}
                      </td>

                      {/* VACANT ROOMS / OVERBOOKING */}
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

                      {/* OCCUPANCY RATE + PROGRESS BAR */}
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
                            {day.occupancy_rate.toFixed(1)}%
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