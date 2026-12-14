/**
 * roomRack.jsx: presentation layer of the Room Rack screen. (UI Layer)
 */

import { useState, useMemo } from 'react';
import { useRoomRack } from '../hooks/useHotelData';
import RoomDetailModal from '../components/rack/RoomDetailModal';
import NewReservationModal from '../components/dashboard/NewReservationModal';
import { Loader2, AlertCircle, BedDouble, Filter, Plus } from 'lucide-react';

// DRY principle: room status labels and tones are managed from a single place.
// Occupancy (O*) and cleanliness (*C/*D) are separate channels; card style carries occupancy, dot/badge carries cleanliness.
const STATUS_CONFIG = {
  ALL: { label: 'All' },
  VC: { label: 'Vacant Clean (VC)', tone: 'ok' },
  VD: { label: 'Vacant Dirty (VD)', tone: 'warn' },
  OC: { label: 'Occupied Clean (OC)', tone: 'ok' },
  OD: { label: 'Occupied Dirty (OD)', tone: 'warn' },
  OOO: { label: 'Out of Order (OOO)', tone: 'bad' },
};

// Card surfaces. Vacant-clean rooms stay in the calmest look; no green border.
const CARD_STYLE = {
  VC: 'border-line bg-surface text-ink hover:border-line-strong',
  VD: 'border-line bg-surface text-ink hover:border-line-strong',
  OC: 'border-line bg-sunken text-ink hover:border-line-strong',
  OD: 'border-line bg-sunken text-ink hover:border-line-strong',
  OOO: 'border-bad-line bg-bad-bg text-bad-fg hover:border-bad-dot',
};

// Full class names are written out explicitly so Tailwind can compile them.
const TONE_BADGE = {
  ok: 'bg-ok-bg text-ok-fg border-ok-line',
  warn: 'bg-warn-bg text-warn-fg border-warn-line',
  bad: 'bg-bad-bg text-bad-fg border-bad-line',
  quiet: 'bg-quiet-bg text-quiet-fg border-quiet-line',
};

const TONE_DOT = {
  ok: 'bg-ok-dot',
  warn: 'bg-warn-dot',
  bad: 'bg-bad-dot',
  quiet: 'bg-quiet-dot',
};

const RoomRack = () => {
  const { data: rackData, isLoading, isError, error } = useRoomRack();  // fetches room statuses from the Django backend and caches them in the browser. Destructured to pull out only what's needed.

  const [filterStatus, setFilterStatus] = useState('ALL'); // Drives the rendered rack / filterStatus: read value / setFilterStatus: setter (called when the filter changes)
  const [selectedDetailRoom, setSelectedDetailRoom] = useState(null); // Tracks which room's detail modal is open (null = closed).
  const [selectedResRoomId, setSelectedResRoomId] = useState(null); // Tracks whether the quick reservation / check-in modal is open (null = closed).

  // Business logic router
  const handleRoomClick = (room) => {
    setSelectedDetailRoom(room);
  };

  // Frontend Filtreleme
  const filteredRack = useMemo(() => { // memoized so the filtered rack is cached and the work isn't repeated on every render
    if (!rackData) return [];  // returns empty if the DB response hasn't arrived yet. Doesn't crash.
    if (filterStatus === 'ALL') return Object.entries(rackData);  // if the filter is "all", no filtering is done. Converts the object into an array of entries.

    const filtered = {}; // empty bucket collecting the rooms that pass the filter.
    Object.entries(rackData).forEach(([floor, rooms]) => { // converts rackData to an array and loops over it with forEach.
      const matchingRooms = rooms.filter(r => r.status === filterStatus); // keeps only the rooms matching the filterStatus state.
      if (matchingRooms.length > 0) filtered[floor] = matchingRooms; // if any rooms match, adds them to the filtered result.
    });
    return Object.entries(filtered); // returns the filtered room list as an array.
  }, [rackData, filterStatus]); // re-run the filter when these values change.

  if (isLoading) { // while isLoading is true, show the loading message.
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center text-ink-muted">
        <Loader2 className="mb-4 size-8 animate-spin" strokeWidth={1.75} />
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">Loading Floor Plan...</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-bad-line bg-bad-bg p-5 text-bad-fg">
        <AlertCircle size={20} strokeWidth={1.75} className="shrink-0" />
        <div>
          <p className="text-sm font-medium">Could not load room plan data</p>
          <p className="mt-1 text-sm">{error?.response?.data?.detail || error.message}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">

      {/* Top bar & filters */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-ink">Room Rack</h2>
          <p className="mt-0.5 text-sm text-ink-muted">Interactive room and guest status by floor</p>
        </div>

        {/* renders one filter button per status. */}
        <div className="flex flex-wrap items-center gap-2">
          <Filter size={16} strokeWidth={1.75} className="mx-1 text-ink-faint" />
          {Object.entries(STATUS_CONFIG).map(([key, config]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterStatus(key)}
              className={`inline-flex h-8 items-center justify-center rounded-lg px-3 text-xs font-medium transition duration-150 motion-reduce:transition-none cursor-pointer ${
                filterStatus === key
                  ? 'bg-ink text-paper-50'
                  : 'border border-line-strong bg-surface text-ink-soft hover:bg-sunken'
              }`}
            >
              {config.label}
            </button>
          ))}
        </div>
      </div>

      {/* Grid Render */}
      {filteredRack.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface p-16 text-center text-ink-muted">
          <BedDouble size={44} strokeWidth={1.5} className="mx-auto mb-4 text-ink-faint" />
          <p className="text-sm font-medium text-ink-soft">No rooms match these criteria.</p>
        </div>
      ) : (
        filteredRack.map(([floor, rooms]) => (
          <div key={floor} className="rounded-xl border border-line bg-surface p-6 shadow-card">
            <h3 className="mb-4 flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
              Floor {floor}
              <span className="h-px flex-1 bg-line" aria-hidden="true" />
            </h3>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7">
              {rooms.map((room) => {
                const config = STATUS_CONFIG[room.status] || STATUS_CONFIG.OOO;
                const tone = config.tone || 'quiet';
                const activeRes = room.relevant_reservations?.[0];
                const isOccupied = room.status === 'OC' || room.status === 'OD';

                return (
                  <div
                    key={room.id}
                    onClick={() => handleRoomClick(room)}
                    className={`group relative flex min-h-[112px] cursor-pointer select-none flex-col justify-between overflow-hidden rounded-xl border p-3.5 transition duration-150 motion-reduce:transition-none ${CARD_STYLE[room.status] || CARD_STYLE.OOO}`}
                  >
                    {/* Occupancy channel: 3 px ink stripe on the left */}
                    {isOccupied && (
                      <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                    )}

                    <div>
                      <div className="mb-1 flex items-start justify-between gap-2">
                        <span className="text-lg font-semibold tabular-nums tracking-tight">
                          {room.room_number}
                        </span>
                        {/* Cleanliness channel: dot + badge */}
                        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${TONE_BADGE[tone]}`}>
                          <span className={`size-1.5 rounded-full ${TONE_DOT[tone]}`} aria-hidden="true" />
                          {room.status}
                        </span>
                      </div>
                      <div className="font-mono text-xs text-ink-muted">
                        {room.room_type_code}
                      </div>
                    </div>

                    <div className="mt-2 border-t border-line pt-2">
                      {activeRes ? (
                        <div className="truncate">
                          <p
                            className="truncate text-sm font-medium"
                            title={`${activeRes.guest?.first_name || ''} ${activeRes.guest?.last_name || ''}`}
                          >
                            {activeRes.guest
                              ? `${activeRes.guest.first_name} ${activeRes.guest.last_name}`
                              : activeRes.status.replace('_', ' ')}
                          </p>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation; // prevents the card's click event (RoomDetailModal) from firing.
                            setSelectedResRoomId(room.id) // only opens the reservation modal.
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-soft transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                        >
                          <Plus size={12} strokeWidth={2} /> Reservation
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {/* Modallar */}
      <RoomDetailModal
        isOpen={!!selectedDetailRoom}
        onClose={() => setSelectedDetailRoom(null)}
        room={selectedDetailRoom}
      />

      <NewReservationModal
        isOpen={!!selectedResRoomId}
        onClose={() => setSelectedResRoomId(null)}
        initialRoomId={selectedResRoomId}
      />
    </div>
  );
};

export default RoomRack;
