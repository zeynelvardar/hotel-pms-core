/**
 * Dolu veya arızalı bir odaya tıklandığında açılacak, misafir bilgisini 
 * gösteren ve housekeeping işlemlerini (room statüs değişme) işlemlerini
 * tek tıkla yapmamızı sağlayan bileşen.
 */

import { X, User, Calendar, BedDouble, Sparkles, AlertTriangle, ShieldAlert } from 'lucide-react';
import { useChangeRoomStatus } from '../../hooks/useHotelData';
import { formatDate } from '../../utils/formatters';

// Doluluk ve temizlik ayrı kanallardır. Temizlik tonu yalnız nokta + rozet taşır.
const HK_TONE = {
    VC: 'ok',
    VD: 'warn',
    OC: 'ok',
    OD: 'warn',
    OOO: 'bad',
};

const HK_LABEL = {
    VC: 'Boş Temiz',
    VD: 'Boş Kirli',
    OC: 'Dolu Temiz',
    OD: 'Dolu Kirli',
    OOO: 'Arızalı',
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

const RES_STATUS = {
    RESERVED: { label: 'Rezerve', badge: 'bg-info-bg text-info-fg border-info-line' },
    IN_HOUSE: { label: 'Konaklayan', badge: 'bg-ink text-paper-50 border-ink' },
    CHECKED_OUT: { label: 'Ayrıldı', badge: 'bg-quiet-bg text-quiet-fg border-quiet-line' },
    CANCELLED: { label: 'İptal', badge: 'bg-bad-bg text-bad-fg border-bad-line' },
    NO_SHOW: { label: 'No-Show', badge: 'bg-bad-bg text-bad-fg border-bad-line' },
};

const RoomDetailModal = ({ isOpen, onClose, room }) => { //çağırıldığı zaman üst bileşenden içine gelen parametreler.
    const statusMutation = useChangeRoomStatus(); // çağırıldığında isteği useHotelData'dan atar.
    
    if (!isOpen || !room) return null; // eğer oda yoksa ve açılmamışsa boş dön

    const handleStatusChange = (newStatus) => { // butonların onClick olayları tarafından tetiklenen olay yöneticisidir. (event handler)
        statusMutation.mutate( // yukarıda, useChangeRoomStatus'den gelen mutate fonksiyonu, TSQuery'nin isPending bayrağını true yapar butonlar kitlenir ve axios isteği backen'e gider.
            { roomId: room.id, status: newStatus }, // 1. argüman useChangeRoomStatus içindeki mutationFn'ye aktarılacak veri nesnesidir.
            { onSuccess: () => onClose() } // sunucudan başarılı onayı gelirse modal'ı kapat.
        );
    };

    const res = room.relevant_reservations?.[0]; // Backend'den prefetch_related ile gelen güncel rezervasyon.
    const isDirty = room.status === 'VD' || room.status === 'OD'; // eğer oda kirliyse değişken isDirty true olur
    const isOccupied = room.status === 'OC' || room.status === 'OD';

    const hkTone = HK_TONE[room.status] || 'quiet';
    const hkLabel = HK_LABEL[room.status] || room.status;
    const resStatus = res ? (RES_STATUS[res.status] || { label: res.status.replace('_', ' '), badge: TONE_BADGE.quiet }) : null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-paper-900/40 backdrop-blur-[2px] p-4">
            <div className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay">

                {/* Header */}
                <div className="flex items-start justify-between gap-3 rounded-t-2xl border-b border-line bg-canvas px-6 py-5">
                    <div className="min-w-0">
                        <h2 className="flex items-center gap-2 text-[18px] font-semibold tracking-tight text-ink tabular-nums">
                            <BedDouble className="shrink-0 text-ink-muted" size={18} strokeWidth={1.75} />
                            Oda {room.room_number}
                        </h2>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            {room.room_type_code && (
                                <span className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-xs text-ink-soft">
                                    {room.room_type_code}
                                </span>
                            )}
                            <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${TONE_BADGE[hkTone]}`}>
                                <span className={`size-1.5 rounded-full ${TONE_DOT[hkTone]}`} aria-hidden="true" />
                                {hkLabel} ({room.status})
                            </span>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        title="Kapat"
                        className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-ink-muted transition duration-150 hover:bg-sunken hover:text-ink motion-reduce:transition-none cursor-pointer"
                    >
                        <X size={18} strokeWidth={1.75} />
                    </button>
                </div>

                {/* Content */}
                <div className="space-y-6 px-6 py-6">
                    {/* Konaklama Detayları */}
                    <div>
                        <h3 className="mb-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">Misafir & Konaklama</h3>
                        {res ? (
                            <div className={`relative space-y-3 overflow-hidden rounded-xl border border-line p-4 ${isOccupied ? 'bg-sunken' : 'bg-surface'}`}>
                                {isOccupied && (
                                    <span className="absolute inset-y-0 left-0 w-[3px] bg-ink" aria-hidden="true" />
                                )}
                                <div className="flex items-center gap-2 text-sm font-medium text-ink">
                                    <User size={16} strokeWidth={1.75} className="text-ink-muted" />
                                    <span>{res.guest?.first_name} {res.guest?.last_name}</span>
                                </div>
                                <div className="flex items-center gap-1.5 text-sm text-ink-soft tabular-nums">
                                    <Calendar size={14} strokeWidth={1.75} className="text-ink-muted" />
                                    <span>{formatDate(res.check_in_date)} &rarr; {formatDate(res.check_out_date)}</span>
                                </div>
                                <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${resStatus.badge}`}>
                                    {resStatus.label}
                                </span>
                            </div>
                        ) : (
                            <div className="rounded-xl border border-line bg-canvas p-4 text-center">
                                <p className="text-sm text-ink-muted">Bu odada anlık bir konaklama bulunmuyor.</p>
                            </div>
                        )}
                    </div>
                    
                    {/* Housekeeping Aksiyonları */}
                    <div>
                        <h3 className="mb-3 text-[11px] font-medium uppercase tracking-wider text-ink-muted">Oda Durumu İşlemleri</h3>
                        <div className="grid grid-cols-2 gap-3">
                            {isDirty ? (
                                <button
                                    type="button"
                                    onClick={() => handleStatusChange(room.status === 'VD' ? 'VC' : 'OC')}
                                    disabled={statusMutation.isPending}
                                    className="inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border border-ok-line bg-ok-bg p-3 text-xs font-medium text-ok-fg transition duration-150 hover:bg-ok-line motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer"
                                >
                                    <Sparkles size={18} strokeWidth={1.75} /> Temiz İşaretle (Clean)
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => handleStatusChange(room.status === 'VC' ? 'VD' : 'OD')}
                                    disabled={statusMutation.isPending}
                                    className="inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border border-warn-line bg-warn-bg p-3 text-xs font-medium text-warn-fg transition duration-150 hover:bg-warn-line motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer"
                                >
                                    <AlertTriangle size={18} strokeWidth={1.75} /> Kirli İşaretle (Dirty)
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => handleStatusChange(room.status === 'OOO' ? 'VD' : 'OOO')}
                                disabled={statusMutation.isPending}
                                className={`inline-flex h-auto flex-col items-center justify-center gap-1.5 rounded-xl border p-3 text-xs font-medium transition duration-150 motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-paper-100 disabled:text-paper-500 cursor-pointer ${
                                    room.status === 'OOO'
                                        ? 'border-line-strong bg-surface text-ink-soft hover:bg-sunken'
                                        : 'border-bad-line bg-bad-bg text-bad-fg hover:bg-bad-line'
                                }`}
                            >
                                <ShieldAlert size={18} strokeWidth={1.75} /> {room.status === 'OOO' ? 'Servise Geri Al' : 'Arızalı (OOO) Yap'}
                            </button>
                        </div>
                    </div>
                </div>

                {/* Alt bar */}
                <div className="flex items-center justify-end border-t border-line bg-canvas px-6 py-4">
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition duration-150 hover:bg-sunken motion-reduce:transition-none cursor-pointer"
                    >
                        Kapat
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RoomDetailModal;
