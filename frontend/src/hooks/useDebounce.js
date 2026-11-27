/**
 * useDebounce:
 * Sık değişen metin/filtre girdilerini belirlenen gecikme süresi kadar bekletir.
 * Kullanıcı yazmayı bitirene kadar gereksiz server-side API çağrılarını önler.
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