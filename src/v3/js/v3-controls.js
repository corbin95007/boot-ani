import { renderPasswordDots } from './v3-dom.js?v=3.3.2';

const ACTION_MESSAGES = {
  shutdown: 'CONFIRM SYSTEM POWER OFF?',
  reboot: 'CONFIRM SYSTEM REBOOT?',
  suspend: 'CONFIRM SYSTEM SUSPEND?',
};

function updateMuteButtonUI(btn, muted) {
  if (!btn) return;
  const label = muted ? 'Audio off' : 'Audio on';
  btn.setAttribute('aria-pressed', String(muted));

  if (btn.children.length === 0) {
    btn.textContent = label;
    return;
  }

  for (const node of btn.childNodes) {
    if (node.nodeType === 3 && node.textContent.trim()) {
      node.textContent = label;
      return;
    }
  }

  const inner = btn.querySelector('.mute-label, span');
  if (inner) {
    inner.textContent = label;
  }
}

/**
 * Bind Shot 01 interactive controls: focus capture, blinking caret typing state,
 * CapsLock warning, Option A orbital lock-back coupling, auth submit, mute toggle,
 * and power modal confirmation flow.
 */
export function initV3Controls({ dom, bridge, audio, stateMachine, coreEmblemOrbit, config }) {
  let isSubmitting = false;
  let pendingPowerAction = null;
  let caretTimer = null;
  let prevLength = dom.passwordInput?.value?.length || 0;
  let lastKeyRepeat = false;

  const isPowerModalOpen = () => {
    return Boolean(dom.powerModal && !dom.powerModal.hidden && dom.powerModal.classList.contains('is-open'));
  };

  const canAcceptInput = () => {
    if (isPowerModalOpen()) return false;
    if (typeof stateMachine?.canAcceptInput === 'function') {
      return Boolean(stateMachine.canAcceptInput());
    }
    const s = stateMachine?.getState?.();
    return s === 'STANDBY' || s === 'AUTH_ERROR' || s === 'BOOT';
  };

  const focusPassword = () => {
    if (isPowerModalOpen() || !dom.passwordInput) return;
    dom.passwordInput.focus({ preventScroll: true });
  };

  const setTypingCaret = () => {
    if (!dom.pwdCaret) return;
    dom.pwdCaret.classList.add('is-typing');
    if (caretTimer !== null) {
      clearTimeout(caretTimer);
    }
    caretTimer = setTimeout(() => {
      caretTimer = null;
      dom.pwdCaret?.classList.remove('is-typing');
    }, 320);
  };

  const syncCapsLock = (e) => {
    if (!dom.capsWarning || typeof e.getModifierState !== 'function') return;
    const capsOn = Boolean(e.getModifierState('CapsLock'));
    dom.capsWarning.hidden = !capsOn;
  };

  const resetPowerConfirm = () => {
    pendingPowerAction = null;
    if (dom.powerModal) {
      dom.powerModal.classList.remove('show-confirm');
    }
    if (dom.powerConfirmWrap) {
      dom.powerConfirmWrap.hidden = true;
    }
  };

  const openPowerModal = () => {
    if (!dom.powerModal) return;
    dom.powerModal.hidden = false;
    dom.powerModal.classList.add('is-open');
    dom.powerBtn?.setAttribute('aria-expanded', 'true');
    resetPowerConfirm();
  };

  const closePowerModal = () => {
    if (!dom.powerModal) return;
    resetPowerConfirm();
    dom.powerModal.classList.remove('is-open');
    dom.powerModal.hidden = true;
    dom.powerBtn?.setAttribute('aria-expanded', 'false');
    focusPassword();
  };

  const showPowerConfirm = (action) => {
    if (!dom.powerModal || !action) return;
    pendingPowerAction = action;
    dom.powerModal.classList.add('show-confirm');
    if (dom.powerConfirmWrap) {
      dom.powerConfirmWrap.hidden = false;
    }
    if (dom.powerConfirmText) {
      dom.powerConfirmText.textContent = ACTION_MESSAGES[action] || `CONFIRM ${String(action).toUpperCase()}?`;
    }
  };

  const execPowerAction = () => {
    if (!pendingPowerAction) return;
    const action = pendingPowerAction;
    if (typeof bridge?.power === 'function') {
      bridge.power(action);
    } else if (typeof bridge?.powerAction === 'function') {
      bridge.powerAction(action);
    }
  };

  const getUsername = () => {
    return (
      config?.loginName ||
      config?.displayData?.loginName ||
      config?.userName?.toLowerCase() ||
      config?.displayData?.userName?.toLowerCase() ||
      dom.operatorPillName?.textContent?.trim()?.toLowerCase() ||
      'operator'
    );
  };

  const submitAuth = async () => {
    if (isSubmitting || !canAcceptInput()) return;
    audio?.unlock?.();

    const pw = dom.passwordInput?.value ?? '';
    const user = getUsername();
    isSubmitting = true;

    try {
      const result = await bridge.authenticate(user, pw);
      if (result?.ok) {
        if (dom.passwordInput) dom.passwordInput.value = '';
        prevLength = 0;
        renderPasswordDots(dom, 0, { animateLast: false });
        stateMachine?.triggerPass?.();
      } else {
        if (dom.passwordInput) dom.passwordInput.value = '';
        prevLength = 0;
        renderPasswordDots(dom, 0, { animateLast: false });
        focusPassword();
        stateMachine?.triggerFail?.(result?.message);
      }
    } catch (err) {
      if (dom.passwordInput) dom.passwordInput.value = '';
      prevLength = 0;
      renderPasswordDots(dom, 0, { animateLast: false });
      focusPassword();
      stateMachine?.triggerFail?.(err?.message);
    } finally {
      isSubmitting = false;
    }
  };

  // Click/pointerdown anywhere on password box focuses hidden input & unlocks audio
  const handlePasswordBoxPointerDown = () => {
    audio?.unlock?.();
  };

  const handlePasswordBoxClick = () => {
    audio?.unlock?.();
    focusPassword();
  };

  const handlePasswordFocus = () => {
    audio?.unlock?.();
  };

  const handleInput = () => {
    audio?.unlock?.();

    if (stateMachine?.getState?.() === 'AUTH_ERROR') {
      stateMachine.clearAuthError?.();
    }

    const val = dom.passwordInput?.value ?? '';
    const len = val.length;
    const increased = len > prevLength;
    const decreased = len < prevLength;
    prevLength = len;

    renderPasswordDots(dom, len, { animateLast: increased });
    setTypingCaret();

    if (!lastKeyRepeat) {
      if (increased) {
        audio?.playKeyTick?.();
      } else if (decreased) {
        if (typeof audio?.playBackspaceTick === 'function') {
          audio.playBackspaceTick();
        } else {
          audio?.playKeyTick?.();
        }
      }
    }

    if (len > 0) {
      coreEmblemOrbit?.lockToRest?.();
    } else {
      coreEmblemOrbit?.resumeIfEmpty?.();
    }
  };

  const handleInputKeyDown = (e) => {
    audio?.unlock?.();
    lastKeyRepeat = Boolean(e.repeat);
    syncCapsLock(e);

    if (e.key === 'Enter') {
      e.preventDefault();
      submitAuth();
    }
  };

  const handleInputKeyUp = (e) => {
    lastKeyRepeat = false;
    syncCapsLock(e);
  };

  const handleFormSubmit = (e) => {
    e.preventDefault();
    audio?.unlock?.();
    submitAuth();
  };

  const handleGrantClick = () => {
    audio?.unlock?.();
    submitAuth();
  };

  const handleGlobalKeyDown = (e) => {
    audio?.unlock?.();
    lastKeyRepeat = Boolean(e.repeat);
    syncCapsLock(e);

    if (e.key === 'Escape') {
      if (isPowerModalOpen()) {
        e.preventDefault();
        closePowerModal();
        return;
      }
      if (stateMachine?.getState?.() === 'AUTH_SUCCESS' && config?.allowSkip === true) {
        e.preventDefault();
        stateMachine.skipToDissolve?.();
        return;
      }
    }

    if (isPowerModalOpen() || !canAcceptInput()) return;
    if (document.activeElement === dom.passwordInput) return;

    // Ignore typing while interacting with other UI controls
    if (e.target && e.target.closest && e.target.closest('button, a, input, textarea, select')) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      submitAuth();
      return;
    }

    if (e.key === 'Backspace' && dom.passwordInput) {
      e.preventDefault();
      focusPassword();
      if (dom.passwordInput.value.length > 0) {
        dom.passwordInput.value = dom.passwordInput.value.slice(0, -1);
        dom.passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      focusPassword();
    }
  };

  const handleGlobalKeyUp = (e) => {
    lastKeyRepeat = false;
    syncCapsLock(e);
  };

  const handleMuteClick = () => {
    audio?.unlock?.();
    const nextMuted = typeof audio?.toggleMute === 'function'
      ? Boolean(audio.toggleMute())
      : (() => {
          const current = Boolean(audio?.isMuted?.());
          audio?.setMuted?.(!current);
          return !current;
        })();
    updateMuteButtonUI(dom.muteBtn, nextMuted);
  };

  const handlePowerBtnClick = () => {
    audio?.unlock?.();
    openPowerModal();
  };

  const handlePowerModalBackdropClick = (e) => {
    if (e.target === dom.powerModal) {
      closePowerModal();
    }
  };

  const powerActionHandlers = [];
  const powerBtns = dom.powerActionBtns || [];
  powerBtns.forEach((btn) => {
    if (!btn) return;
    const action = btn.dataset?.action || (btn.id?.includes('shutdown') ? 'shutdown' : btn.id?.includes('suspend') ? 'suspend' : 'reboot');
    const handler = () => showPowerConfirm(action);
    btn.addEventListener('click', handler);
    powerActionHandlers.push([btn, handler]);
  });

  // Attach listeners
  dom.passwordBox?.addEventListener('pointerdown', handlePasswordBoxPointerDown);
  dom.passwordBox?.addEventListener('click', handlePasswordBoxClick);
  dom.passwordInput?.addEventListener('focus', handlePasswordFocus);
  dom.passwordInput?.addEventListener('input', handleInput);
  dom.passwordInput?.addEventListener('keydown', handleInputKeyDown);
  dom.passwordInput?.addEventListener('keyup', handleInputKeyUp);
  dom.authForm?.addEventListener('submit', handleFormSubmit);
  dom.grantBtn?.addEventListener('click', handleGrantClick);
  dom.muteBtn?.addEventListener('click', handleMuteClick);
  dom.powerBtn?.addEventListener('click', handlePowerBtnClick);
  dom.powerModal?.addEventListener('click', handlePowerModalBackdropClick);
  dom.powerCloseBtn?.addEventListener('click', closePowerModal);
  dom.powerConfirmNo?.addEventListener('click', closePowerModal);
  dom.powerConfirmYes?.addEventListener('click', execPowerAction);
  document.addEventListener('keydown', handleGlobalKeyDown);
  document.addEventListener('keyup', handleGlobalKeyUp);

  const destroy = () => {
    if (caretTimer !== null) {
      clearTimeout(caretTimer);
      caretTimer = null;
    }
    dom.pwdCaret?.classList.remove('is-typing');

    dom.passwordBox?.removeEventListener('pointerdown', handlePasswordBoxPointerDown);
    dom.passwordBox?.removeEventListener('click', handlePasswordBoxClick);
    dom.passwordInput?.removeEventListener('focus', handlePasswordFocus);
    dom.passwordInput?.removeEventListener('input', handleInput);
    dom.passwordInput?.removeEventListener('keydown', handleInputKeyDown);
    dom.passwordInput?.removeEventListener('keyup', handleInputKeyUp);
    dom.authForm?.removeEventListener('submit', handleFormSubmit);
    dom.grantBtn?.removeEventListener('click', handleGrantClick);
    dom.muteBtn?.removeEventListener('click', handleMuteClick);
    dom.powerBtn?.removeEventListener('click', handlePowerBtnClick);
    dom.powerModal?.removeEventListener('click', handlePowerModalBackdropClick);
    dom.powerCloseBtn?.removeEventListener('click', closePowerModal);
    dom.powerConfirmNo?.removeEventListener('click', closePowerModal);
    dom.powerConfirmYes?.removeEventListener('click', execPowerAction);
    powerActionHandlers.forEach(([btn, handler]) => btn.removeEventListener('click', handler));
    document.removeEventListener('keydown', handleGlobalKeyDown);
    document.removeEventListener('keyup', handleGlobalKeyUp);
  };

  return {
    focusPassword,
    destroy,
  };
}
