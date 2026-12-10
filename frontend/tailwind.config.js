/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      colors: {
        // Sıcak kâğıt ölçeği
        paper: {
          25: '#FCFBF8',
          50: '#F8F5EF',
          100: '#F2EEE5',
          200: '#E8E2D5',
          300: '#D8D0BF',
          400: '#B9AF9B',
          500: '#8A806E',
          600: '#6B6355',
          700: '#4B453B',
          800: '#2E2A24',
          900: '#1C1A17',
        },
        // Yüzey ve çizgi rolleri
        canvas: '#F8F5EF',
        surface: '#FFFFFF',
        sunken: '#F2EEE5',
        line: '#E8E2D5',
        'line-strong': '#D8D0BF',
        control: '#8A806E',
        // Metin rolleri
        ink: {
          DEFAULT: '#1C1A17',
          soft: '#4B453B',
          muted: '#6B6355',
          faint: '#7A7160',
        },
        // Sol menü
        side: {
          DEFAULT: '#1C1A17',
          hover: '#2B2823',
          text: '#B3AA97',
        },
        // Pirinç aksan (yalnızca küçük vurgular)
        brass: {
          400: '#B08D57',
          600: '#8A6A3A',
        },
        // Durum aileleri: fg / bg / line / dot
        ok: { fg: '#2D5A3A', bg: '#E8F1E9', line: '#BFD6C3', dot: '#3E7B4F' },
        warn: { fg: '#7A4E0C', bg: '#FBF0D9', line: '#EBD3A0', dot: '#B5790F' },
        bad: { fg: '#8F2A24', bg: '#FBE9E6', line: '#EEC2BB', dot: '#C2453A' },
        info: { fg: '#2B4A6E', bg: '#E8EEF6', line: '#C5D3E6', dot: '#4A6F9B' },
        quiet: { fg: '#4B453B', bg: '#F2EEE5', line: '#E0D9CA', dot: '#8A806E' },
      },
      boxShadow: {
        card: '0 1px 2px rgba(28, 26, 23, 0.04)',
        overlay: '0 20px 48px -12px rgba(28, 26, 23, 0.25)',
      },
    },
  },
  plugins: [],
}
