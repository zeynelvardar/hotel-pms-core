/**
 * PostCSS configuration that instructs the Vite compiler to convert
 * Tailwind CSS classes into plain CSS the browser can understand, and to optimize them,
 * in React projects.
 */

export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};