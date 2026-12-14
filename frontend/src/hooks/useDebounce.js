/**
 * useDebounce:
 * Delays frequently changing text/filter inputs by the given delay.
 * Prevents unnecessary server-side API calls until the user has finished typing.
 */

import { useEffect, useState } from 'react';

export const useDebounce = (value, delay = 300) => {
    const [debouncedValue, setDebouncedValue] = useState(value);

    useEffect(() => {
        if (delay <= 0) {
            setDebouncedValue(value);
            return undefined;
        }

        const timerId = setTimeout(() => {
            setDebouncedValue(value);
        }, delay);

        return () => clearTimeout(timerId);
    }, [value, delay]);

    return debouncedValue;
};

export default useDebounce;