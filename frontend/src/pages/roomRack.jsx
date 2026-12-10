/**
 * roomRack.jsx : Room Rack ekranının sunum katmanıdır. (UI Layer)
 */

import { useState, useMemo } from 'react';
import { useRoomRack } from '../hooks/useHotelData';
import RoomDetailModal from '../components/rack/RoomDetailModal';
import NewReservationModal from '../components/dashboard/NewReservationModal';
import { Loader2, AlertCircle, BedDouble, Filter, Plus } from 'lucide-react';

// DRY Prensibi: Oda statü etiketleri ve tonları tek merkezden yönetilir.
// Doluluk (O*) ve temizlik (*C/*D) ayrı kanallardır; kart stili doluluğu, nokta/rozet temizliği taşır.
const STATUS_CONFIG = {
  ALL: { label: 'Tümü' },
  VC: { label: 'Boş Temiz (VC)', tone: 'ok' },
  VD: { label: 'Boş Kirli (VD)', tone: 'warn' },
  OC: { label: 'Dolu Temiz (OC)', tone: 'ok' },
  OD: { label: 'Dolu Kirli (OD)', tone: 'warn' },
  OOO: { label: 'Arızalı (OOO)', tone: 'bad' },
};

// Kart yüzeyleri. Boş-temiz odalar en sakin görünümde kalır; yeşil kenarlık yok.
const CARD_STYLE = {
  VC: 'border-line bg-surface text-ink hover:border-line-strong',
  VD: 'border-line bg-surface text-ink hover:border-line-strong',
  OC: 'border-line bg-sunken text-ink hover:border-line-strong',
  OD: 'border-line bg-sunken text-ink hover:border-line-strong',
  OOO: 'border-bad-line bg-bad-bg text-bad-fg hover:border-bad-dot',
};

// Tailwind'in sınıfları derleyebilmesi için tam sınıf adları açıkça yazılır.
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
  const { data: rackData, isLoading, isError, error } = useRoomRack();  // odalarının durumunu django back'enden çekip tarayıcının cache'ine alındığı fonksiyondur. Nesne parçalma yapılır, lazım olanları almak için.

  const [filterStatus, setFilterStatus] = useState('ALL'); // Rack'i Ekrana Basar / filterStatus: okuma değişkeni / setFilterStatus: yazma değişkeni (güncelleme yapıldığında çağırılır)
  const [selectedDetailRoom, setSelectedDetailRoom] = useState(null); // Ekranda hangi odanın detay modal'ının açık olduğunu/olmadığını takip eden hafıza kutusudur.
  const [selectedResRoomId, setSelectedResRoomId] = useState(null); // Hızlı rezervasyon / Check-in modalının açık olup olmadığını takip eden hafıza kutusudur.

  // İş Mantığı Yönlendiricisi
  const handleRoomClick = (room) => {
    setSelectedDetailRoom(room);
  };

  // Frontend Filtreleme
  const filteredRack = useMemo(() => { // rack verisi filtrelendiğinde cache'de tutulması için useMemo kullanılır ve maliyeti önler
    if (!rackData) return [];  // henüz db'den cevap gelmediyse boş döner. çökmez.
    if (filterStatus === 'ALL') return Object.entries(rackData);  // eğer filtre tüm odalar ise eleme yapılmaz. Liste yapısını ARRAY'e dönüştürür.

    const filtered = {}; // filtreden geçen odaları toplayacağımız boş sepet.
    Object.entries(rackData).forEach(([floor, rooms]) => { // rackData array'e dönüştürülüp forEach ile döngüye sokulur. Döngünün her adımınında fonksiyon çalışır.
      const matchingRooms = rooms.filter(r => r.status === filterStatus); // filterStatus state'ine göre döngüde yazdırılacaklar filtrelenir.
      if (matchingRooms.length > 0) filtered[floor] = matchingRooms; // eğer filtreden sonra eşleşen oda varsa -> filtered listesinin içine ekler.
    });
    return Object.entries(filtered); // array halinde filtrelenmiş oda listesini döner.
  }, [rackData, filterStatus]); // bu değerler değiştiğinde döngüyü çalıştır.

  if (isLoading) { // eğer isLoading true ise yükleniliyor... yazısı yazılır.
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center text-ink-muted">
        <Loader2 className="mb-4 size-8 animate-spin" strokeWidth={1.75} />
        <span className="text-[11px] font-medium uppercase tracking-wider text-ink-muted">Kat Planı Yükleniyor...</span>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-bad-line bg-bad-bg p-5 text-bad-fg">
        <AlertCircle size={20} strokeWidth={1.75} className="shrink-0" />
        <div>
          <p className="text-sm font-medium">Oda planı verisi alınamadı</p>
          <p className="mt-1 text-sm">{error?.response?.data?.detail || error.message}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">

      {/* Üst Bar & Filtreler */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-ink">Oda Planı (Room Rack)</h2>
          <p className="mt-0.5 text-sm text-ink-muted">Kat bazlı interaktif oda ve misafir durumu</p>
        </div>

        {/* her statü için ekrana birer filtre butonu basar. */}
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
          <p className="text-sm font-medium text-ink-soft">Bu kriterlere uygun oda bulunamadı.</p>
        </div>
      ) : (
        filteredRack.map(([floor, rooms]) => (
          <div key={floor} className="rounded-xl border border-line bg-surface p-6 shadow-card">
            <h3 className="mb-4 flex items-center gap-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
              Kat {floor}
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
                    {/* Doluluk kanalı: solda 3 px mürekkep şeridi */}
                    {isOccupied && (
                      <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                    )}

                    <div>
                      <div className="mb-1 flex items-start justify-between gap-2">
                        <span className="text-lg font-semibold tabular-nums tracking-tight">
                          {room.room_number}
                        </span>
                        {/* Temizlik kanalı: nokta + rozet */}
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
                            e.stopPropagation; // Kartın tıklama olayının (RoomDetailModal) tetiklemesini engeller.
                            setSelectedResRoomId(room.id) // Sadece rezervasyon modalını açar.
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-ink-soft transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                        >
                          <Plus size={12} strokeWidth={2} /> Rezervasyon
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
