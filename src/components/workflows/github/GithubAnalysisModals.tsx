import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertTriangle, AlertCircle } from 'lucide-react';

export type AnalysisState = 
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; report: any }
  | { status: 'limit_reached'; message?: string }
  | { status: 'error'; message: string };

interface GithubAnalysisModalsProps {
  analysisState: AnalysisState;
  setAnalysisState: (state: AnalysisState) => void;
}

export function GithubAnalysisModals({
  analysisState,
  setAnalysisState,
}: GithubAnalysisModalsProps) {
  const showModal = ['error', 'limit_reached'].includes(analysisState.status);

  return (
    <AnimatePresence>
      {showModal && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="absolute inset-0 z-50 flex items-center justify-center bg-white/80 backdrop-blur-sm p-4"
        >
          {analysisState.status === 'limit_reached' && (
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-2xl shadow-xl border border-gray-200 p-8 flex flex-col items-center max-w-sm w-full text-center"
            >
              <div className="w-16 h-16 bg-amber-50 rounded-full flex items-center justify-center mb-4 text-amber-600">
                <AlertCircle className="w-8 h-8" />
              </div>
              <h3 className="text-gray-900 font-semibold text-lg mb-2">Daily Scan Limit Reached</h3>
              <p className="text-gray-500 text-sm mb-6">
                {analysisState.message || "You've reached your daily scan limit. The scans-left counter on the home screen shows when your next scan is available."}
              </p>
              <button
                onClick={() => setAnalysisState({ status: 'idle' })}
                className="w-full py-2.5 bg-gray-900 text-white rounded-xl font-medium text-sm hover:bg-gray-800 transition-colors"
              >
                Close
              </button>
            </motion.div>
          )}

          {analysisState.status === 'error' && (
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-2xl shadow-xl border border-gray-200 p-8 flex flex-col items-center max-w-sm w-full"
            >
              <div className="w-16 h-16 bg-red-50 rounded-full flex items-center justify-center mb-4">
                <AlertTriangle className="w-8 h-8 text-red-500" />
              </div>
              <h3 className="text-gray-900 font-semibold text-lg mb-2">Analysis Failed</h3>
              <p className="text-gray-500 text-sm text-center mb-6">{analysisState.message}</p>
              <button
                onClick={() => setAnalysisState({ status: 'idle' })}
                className="w-full py-2.5 bg-gray-900 text-white rounded-xl font-medium text-sm hover:bg-gray-800 transition-colors"
              >
                Try Again
              </button>
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
