/**
 * AgencySelect (dynamic agency selector)
 * - Fetches the agency list from the backend via useAgencies (no hardcoded enum).
 * - The "+" button opens an inline flow to add a new agency; on success, the new agency is selected automatically.
 * - The component does NOT contain a <form>: NewReservationModal and ReservationCardModal can use it inside a form
 *   (nested forms are invalid). Enter adds, Escape cancels.
 * - value: the agency's PK (number) or null. onChange: passes the PK (number) or null.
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
    const [draftName, setDraftName] = useState(''); // Text in the input box for the new agency

    // On successful creation, auto-select the new agency and close the add row
    const createMutation = useCreateAgency((createdAgency) => {
        onChange(createdAgency.id);
        setIsAdding(false);
        setDraftName('');
    });

    const selectedId = value ?? ''; // Falls back to an empty string when no default value is provided

    // If the selected agency is no longer in the active list (e.g. later deactivated), it is still displayed.
    const isUnlisted = Boolean(selectedId) && !agencies?.some((agency) => agency.id === selectedId);

    const handleSelectChange = (e) => { // Handles forwarding the selected value.
        const raw = e.target.value;
        onChange(raw === '' ? null : Number(raw));
    };

    const openAdd = () => { // Opens add mode when the '+' button is clicked
        setDraftName('');
        setIsAdding(true);
    };

    const cancelAdd = () => { // Called when the 'X' button is clicked; clears the text box and closes it.
        setDraftName('');
        setIsAdding(false);
    };

    const submitAdd = () => { // Called when the confirm '✓' button is clicked.
        if (createMutation.isPending) return;
        const normalized = draftName.trim().replace(/\s+/g, ' ');
        if (normalized.length < MIN_NAME_LENGTH) {
            toast.error(`Agency name must be at least ${MIN_NAME_LENGTH} characters long.`);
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
                    placeholder="New agency name"
                    maxLength={MAX_NAME_LENGTH}
                    disabled={createMutation.isPending}
                    className={INPUT_CLASS}
                />
                <button
                    type="button"
                    onClick={submitAdd}
                    disabled={createMutation.isPending}
                    title="Add agency"
                    aria-label="Add agency"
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
                    title="Cancel"
                    aria-label="Cancel"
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
                    {isLoading ? 'Loading...' : 'Default (Walk-in)'}
                </option>
                {agencies?.map((agency) => (
                    <option key={agency.id} value={agency.id}>
                        {agency.name}
                    </option>
                ))}
                {isUnlisted && (
                    <option value={selectedId}>
                        {fallbackLabel || `Inactive agency (#${selectedId})`}
                    </option>
                )}
            </select>
            <button
                type="button"
                onClick={openAdd}
                disabled={disabled}
                title="Add new agency"
                aria-label="Add new agency"
                className={ICON_BTN}
            >
                <Plus size={16} strokeWidth={1.75} />
            </button>
        </div>
    );  
};

export default AgencySelect;