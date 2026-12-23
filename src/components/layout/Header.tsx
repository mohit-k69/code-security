import React, { useEffect, useRef } from 'react';
import { User, ArrowLeft, Key, X, ArrowLeftRight, LogOut } from 'lucide-react';
import { User as UserType } from '../../hooks/useAuth';
import { CodyLogo3D } from '../common/CodyLogo3D';

interface HeaderProps {
  user: UserType;
  isProfileOpen: boolean;
  setIsProfileOpen: (isOpen: boolean) => void;
  openProfileModal: () => void;
  onSignOut: () => void;
  onSwitchAccount?: () => void;
  showRecoveryPrompt?: boolean;
  onDismissRecoveryPrompt?: () => void;
  showBackButton?: boolean;
  onBack?: () => void;
}

export function Header({ 
  user, 
  isProfileOpen, 
  setIsProfileOpen, 
  openProfileModal, 
  onSignOut,
  onSwitchAccount,
  showRecoveryPrompt = false,
  onDismissRecoveryPrompt,
  showBackButton = false,
  onBack
}: HeaderProps) {
  // The account menu closes on a click anywhere outside it, like the provider menus.
  const accountMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isProfileOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setIsProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isProfileOpen, setIsProfileOpen]);

  return (
    <header className="h-[60px] flex items-center justify-between gap-3 px-4 sm:px-6 md:px-7 border-b border-gray-200 bg-white shrink-0 z-10">
      {/* Left: Back (phone, inside a workflow) and the logo */}
      <div className="flex items-center gap-1 min-w-0">
        {showBackButton && (
          <button 
            id="mobile-header-back-btn"
            type="button"
            onClick={onBack}
            className="md:hidden flex items-center justify-center w-10 h-10 -ml-1 rounded-xl text-gray-700 hover:text-gray-900 hover:bg-gray-100 active:bg-gray-200 transition-colors cursor-pointer"
            aria-label="Back to home"
            title="Back to home"
          >
            <ArrowLeft className="w-5 h-5 text-gray-700" />
          </button>
        )}
        <div className="hidden md:block"><CodyLogo3D size={40} /></div>
        <div className="md:hidden"><CodyLogo3D size={34} /></div>
      </div>

      {/* Top-Right Account / Avatar Button */}
      <div className="relative" ref={accountMenuRef}>
        {showRecoveryPrompt && !isProfileOpen && (
          <>
            <div
              aria-hidden="true"
              className="fixed inset-0 z-20 bg-black/10 backdrop-blur-sm"
            />

            <div
              role="status"
              aria-live="polite"
              className="absolute right-0 top-[46px] w-[280px] bg-white border border-gray-200 rounded-2xl shadow-xl z-40 p-4"
            >
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl bg-amber-50 flex items-center justify-center shrink-0">
                <Key className="w-4 h-4 text-amber-600" />
              </div>

              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-semibold text-gray-900">
                  Protect your account
                </div>
                <p className="text-[12px] text-gray-500 leading-relaxed mt-1">
                  Set up recovery codes so you can regain access if you forget your password.
                </p>

                <button
                  type="button"
                  onClick={() => {
                    onDismissRecoveryPrompt?.();
                    openProfileModal();
                  }}
                  className="mt-3 text-[12px] font-semibold text-[#3f2a24] hover:text-[#2c1d19] transition-colors cursor-pointer"
                >
                  Set up recovery codes →
                </button>
              </div>

              <button
                type="button"
                onClick={() => onDismissRecoveryPrompt?.()}
                aria-label="Dismiss recovery code reminder"
                className="w-6 h-6 flex items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            </div>
          </>
        )}

        <button 
          id="profile-dropdown-btn"
          onClick={() => {
            if (showRecoveryPrompt) {
              onDismissRecoveryPrompt?.();
            }
            setIsProfileOpen(!isProfileOpen);
          }}
          className="flex items-center gap-3 cursor-pointer group focus:outline-none"
          aria-label="User profile menu"
        >
          <span className="hidden md:inline text-[14px] font-medium text-gray-700 group-hover:text-gray-900 transition-colors">{user.name}</span>
          <div className="flex w-[35px] h-[35px] md:w-8 md:h-8 items-center justify-center rounded-full bg-gray-100 border border-gray-200 group-hover:bg-gray-200 transition-colors text-gray-600 overflow-hidden shrink-0">
            {user.avatar ? (
              <img src={user.avatar} alt="Profile" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
            ) : (
              <User className="w-[18px] h-[18px] md:w-4 md:h-4" />
            )}
          </div>
        </button>
        {isProfileOpen && (
          <div className="absolute top-full right-0 mt-3 w-56 bg-white border border-gray-200 rounded-2xl overflow-hidden z-30 shadow-xl flex flex-col p-1.5">
            {/* Current Account Information */}
            <div className="px-3 py-2.5 border-b border-gray-100 flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-[#3f2a24] text-white flex items-center justify-center font-semibold text-xs shrink-0 overflow-hidden shadow-xs">
                {user.avatar ? (
                  <img src={user.avatar} alt="Profile" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                ) : (
                  (user.name || user.email || 'U').charAt(0).toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-gray-900 truncate">{user.name}</div>
                <div className="text-[11px] text-gray-500 truncate font-mono">{user.email}</div>
              </div>
            </div>

            {/* Menu Actions */}
            <div className="py-1">
              <button 
                id="profile-modal-btn"
                onClick={() => {
                  setIsProfileOpen(false);
                  openProfileModal();
                }}
                className="w-full text-left px-3 py-2 text-[13px] font-medium text-gray-700 hover:bg-gray-50 hover:text-gray-900 rounded-lg transition-colors flex items-center gap-2.5 cursor-pointer"
              >
                <User className="w-4 h-4 text-gray-400" />
                <span>My Profile</span>
              </button>
              {onSwitchAccount && (
                <button 
                  id="switch-account-btn"
                  onClick={() => {
                    setIsProfileOpen(false);
                    onSwitchAccount();
                  }}
                  className="w-full text-left px-3 py-2 text-[13px] font-medium text-gray-700 hover:bg-gray-50 hover:text-gray-900 rounded-lg transition-colors flex items-center gap-2.5 cursor-pointer"
                >
                  <ArrowLeftRight className="w-4 h-4 text-gray-400" />
                  <span>Switch account</span>
                </button>
              )}
            </div>

            <div className="pt-1 border-t border-gray-100">
              <button 
                id="sign-out-btn"
                onClick={() => {
                  setIsProfileOpen(false);
                  onSignOut();
                }}
                className="w-full text-left px-3 py-2 text-[13px] font-medium text-rose-600 hover:bg-rose-50 rounded-lg transition-colors flex items-center gap-2.5 cursor-pointer"
              >
                <LogOut className="w-4 h-4 text-rose-500" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
