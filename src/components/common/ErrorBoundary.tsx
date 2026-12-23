import React from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** What to show instead of a blank screen when something inside fails to render. */
  fallback?: React.ReactNode;
  /** When this value changes, the boundary tries its children again (e.g. a new report). */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Keeps one broken screen (an unexpected report shape, a failed lazy chunk…)
 * from blanking the whole app. Renders its children unchanged until they throw.
 */
// The project ships no React type package, so the base class is typed here.
const BoundaryBase = React.Component as unknown as new (props: ErrorBoundaryProps) => {
  props: ErrorBoundaryProps;
  state: ErrorBoundaryState;
  setState(state: ErrorBoundaryState): void;
};

export class ErrorBoundary extends BoundaryBase {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[UI] A screen failed to render:', error instanceof Error ? error.message : error);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return this.props.fallback ?? <AppCrashFallback />;
  }
}

/** Whole-app fallback, in the style of the "Unable to load this review." state. */
function AppCrashFallback() {
  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center p-8 text-center bg-white">
      <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-4">
        <AlertTriangle className="w-6 h-6 text-red-600" />
      </div>
      <h3 className="text-xl font-bold text-gray-900 mb-2">Something went wrong.</h3>
      <p className="text-gray-500 text-sm max-w-md mb-6">
        This page couldn't be shown. Reload to try again.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex items-center gap-2 px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 transition-colors cursor-pointer"
      >
        Reload
      </button>
    </div>
  );
}

/** Fallback for a saved review: same look as its "Unable to load this review." state. */
export function ReviewCrashFallback({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-white">
      <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-4">
        <AlertTriangle className="w-6 h-6 text-red-600" />
      </div>
      <h3 className="text-xl font-bold text-gray-900 mb-2">Unable to load this review.</h3>
      <p className="text-red-600 text-sm max-w-md mb-6">
        The analysis report data for this review is unavailable or corrupted.
      </p>
      <button
        onClick={onBack}
        className="inline-flex items-center gap-2 px-4 py-2 bg-gray-900 text-white rounded-lg text-sm font-medium hover:bg-gray-800 transition-colors cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Reviews
      </button>
    </div>
  );
}

/** Fallback for the report pane: same look as its "Analysis Error" state. */
export function ReportCrashFallback() {
  return (
    <div className="w-full bg-white border-l border-gray-200 flex flex-col items-center justify-center h-full p-8 text-center shrink-0">
      <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-3">
        <AlertTriangle className="w-6 h-6 text-red-600" />
      </div>
      <h3 className="text-gray-900 font-medium text-lg">Analysis Error</h3>
      <p className="text-red-600 text-sm mt-2 max-w-xs text-center">
        This report couldn't be shown. Please try again.
      </p>
    </div>
  );
}
