/**
 * main.jsx: The React entry point. It grabs the real DOM node (#root)
 * provided by index.html, initializes the React engine, data/cache layer and styles,
 * and renders the root component <App/>.
 */

import React from 'react';
import ReactDOM from 'react-dom/client'; // React's DOM rendering engine
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'; // Manages cache and request queues.
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'; // Cache/request debugging tools
import App from './App.jsx'
import './index.css'

// Global caching strategy
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60, // Data is considered fresh for 1 minute.
      gcTime: 1000 * 60 * 5, // Unused data is garbage-collected after 5 minutes.
      refetchOnWindowFocus: true, // Refresh data when the front desk agent returns to the window.
      retry: 1, // Retry once more on failure.
    },
  },
});


ReactDOM.createRoot(document.getElementById('root')).render( // Takes index.html and mounts it into the DOM.
  <React.StrictMode /*Renders the component, cleans up, and renders again to detect side effects and leaks.*/>
    <QueryClientProvider client={queryClient}>
      <App />
      {/*Shows a cache-inspection icon in the bottom-right corner during development*/}
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  </React.StrictMode>
);