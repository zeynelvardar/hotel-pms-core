/**
 * AgencySelect (Dinamik Acenta Seçici)
 * - Acenta listesini useAgencies ile backend'den çeker (sabit enum yok).
 * - "+" butonu ile satır içi yeni acenta ekleme akışını açar; başarıda yeni acenta otomatik seçilir.
 * - Bileşen bir <form> İÇERMEZ: NewReservationModal ve ReservationCardModal form içinde kullanılabilir
 *   (iç içe form geçersizdir). Enter ile ekleme, Escape ile iptal desteklenir.
 * - value: acentanın PK'si (number) veya null. onChange: PK (number) ya da null iletir.
 */

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Plus, Check, X, Loader2 } from 'lucide-react';
import { useAgencies, useCreateAgency } from '../../hooks/useHotelData';

const SELECT_CLASS = 'h-10 w-full rounded-lg border border-control bg-surface px-3 text-sm text-ink outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-sunken disabled:border-line';
const INPUT_CLASS = 'h-10 w-full min-w-0 flex-1 rounded-lg border border-control bg-surface px-3 text-sm text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-sunken';
const ICON_BTN = 'inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink transition duration-150 motion-reduce:transition-none hover:bg-sunken disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 disabled:border-transparent cursor-pointer';
const ICON_BTN_PRIMARY = 'inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-ink text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer';

const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 100;

const AgencySelect = ({ value, onChange, disabled = false, fallbackLabel = null }) => {
    const { data: agencies, isLoading } = useAgencies();

    const [isAdding, setIsAdding] = useState(false);
    const [draftName, setDraftName] = useState(''); // yeni eklenen acentanın metin kutusundaki metin

    // Oluşturma başarılıysa yeni acentayı otomatik seç ve ekleme satırını kapat
    const createMutation = useCreateAgency((createdAgency) => {
        onChange(createdAgency.id);
        setIsAdding(false);
        setDraftName('');
    });

    const selectedId = value ?? ''; // default değer boş gelirse empty string döner

    // Seçili acenta aktif listede yoksa (ör. sonradan pasife alındı) yine de gösterilir.
    const isUnlisted = Boolean(selectedId) && !agencies?.some((agency) => agency.id === selectedId);

    const handleSelectChange = (e) => { // seçilen verinin gönderimini yönetir.
        const raw = e.target.value;
        onChange(raw === '' ? null : Number(raw));
    };

    const openAdd = () => { // '+' butonuna bastığımızda ekleme modunu açar
        setDraftName('');
        setIsAdding(true);
    };

    const cancelAdd = () => { // 'X' butonuna bastığımızda çağırırız, metin kutusunu temizler ve kapatır.
        setDraftName('');
        setIsAdding(false);
    };

    const submitAdd = () => { // onay '✓' butonuna bastığımızda çağırırız.
        if (createMutation.isPending) return;
        const normalized = draftName.trim().replace(/\s+/g, ' ');
        if (normalized.length < MIN_NAME_LENGTH) {
            toast.error(`Acenta adı en az ${MIN_NAME_LENGTH} karakter olmalıdır.`);
            return;
        }
        createMutation.mutate(normalized);
    };

    const handleAddKeyDown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            submitAdd();
        } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelAdd();
        }
    };

    if (isAdding) {
        return (
            <div className="flex items-center gap-2">
                <input
                    autoFocus
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={handleAddKeyDown}
                    placeholder="Yeni acenta adı"
                    maxLength={MAX_NAME_LENGTH}
                    disabled={createMutation.isPending}
                    className={INPUT_CLASS}
                />
                <button
                    type="button"
                    onClick={submitAdd}
                    disabled={createMutation.isPending}
                    title="Acentayı ekle"
                    aria-label="Acentayı ekle"
                    className={ICON_BTN_PRIMARY}
                >
                    {createMutation.isPending
                        ? <Loader2 size={15} strokeWidth={1.75} className="animate-spin motion-reduce:animate-none" />
                        : <Check size={15} strokeWidth={1.75} />}
                </button>
                <button
                    type="button"
                    onClick={cancelAdd}
                    disabled={createMutation.isPending}
                    title="Vazgeç"
                    aria-label="Vazgeç"
                    className={ICON_BTN}
                >
                    <X size={15} strokeWidth={1.75} />
                </button>
            </div>
        );
    }

    return (
        <div className="flex items-center gap-2">
            <select
                value={selectedId}
                onChange={handleSelectChange}
                disabled={disabled || isLoading}
                className={`${SELECT_CLASS} min-w-0 flex-1`}
            >
                <option value="">
                    {isLoading ? 'Yükleniyor...' : 'Varsayılan (Walk-in)'}
                </option>
                {agencies?.map((agency) => (
                    <option key={agency.id} value={agency.id}>
                        {agency.name}
                    </option>
                ))}
                {isUnlisted && (
                    <option value={selectedId}>
                        {fallbackLabel || `Pasif acenta (#${selectedId})`}
                    </option>
                )}
            </select>
            <button
                type="button"
                onClick={openAdd}
                disabled={disabled}
                title="Yeni acenta ekle"
                aria-label="Yeni acenta ekle"
                className={ICON_BTN}
            >
                <Plus size={16} strokeWidth={1.75} />
            </button>
        </div>
    );  
};

export default AgencySelect;