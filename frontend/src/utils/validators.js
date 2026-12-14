/**
 * Turkish national ID (TCKN) validation using the real Mod10 algorithm.
 * Blocks invalid input on the client side before anything is sent to the backend.
 */

export const validateTCKN = (tc) => { // TCKN validation check
    if (!tc || !/^[1-9][0-9]{10}$/.test(tc)) return false;

    const digits = tc.split('').map(Number);  // splits the TCKN into an array of single characters, then converts each to a number via .map(Number).

    // 10th digit rule: (sum of odd-position digits * 7 - sum of even-position digits) % 10
    const sumOdds = digits[0] + digits[2] + digits[4] + digits[6] + digits[8];
    const sumEvens = digits[1] + digits[3] + digits[5] + digits[7];
    const d10 = (sumOdds * 7 - sumEvens) % 10;

    if (d10 !== digits[9]) return false;

    // 11th digit rule: sum of the first 10 digits % 10
    const sumFirst10 = digits.slice(0, 10).reduce((acc, val) => acc + val, 0);
    const d11 = sumFirst10 % 10;

    return d11 === digits[10];
};

export const validatePassport = (passport) => {
    // Simple passport validation (alphanumeric, 7-15 characters).
    return /^[A-Z0-9]{7,15}$/i.test(passport);
};
