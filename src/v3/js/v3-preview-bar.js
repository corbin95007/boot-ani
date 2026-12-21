import { v3Audio } from './v3-audio.js?v=3.3.2';

export function createPreviewBar(config, stateMachine, bridge) {
  if (
    (bridge && bridge.isWebKitHost && bridge.isWebKitHost()) ||
    new URLSearchParams(window.location.search).get('production') === '1'
  ) {
    return null;
  }

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.innerHTML = '⚙';
  toggleBtn.setAttribute('aria-label', 'Toggle V3 Preview Controls');
  toggleBtn.style.cssText = [
    'position: fixed',
    'bottom: 20px',
    'right: 20px',
    'z-index: 9500',
    'background: #232326',
    'color: #fff',
    'border: 1px solid rgba(255,255,255,0.18)',
    'border-radius: 50%',
    'width: 40px',
    'height: 40px',
    'cursor: pointer'
  ].join(';');
  document.body.appendChild(toggleBtn);

  const bar = document.createElement('div');
  bar.id = 'v3-preview-bar';
  bar.style.cssText = [
    'position: fixed',
    'bottom: 120px',
    'right: 20px',
    'z-index: 9500',
    'background: rgba(11, 11, 13, 0.94)',
    'color: #f2f3f5',
    'padding: 14px',
    'border-radius: 6px',
    'display: none',
    'flex-direction: column',
    'gap: 10px',
    'border: 1px solid rgba(255,255,255,0.18)',
    'font-family: "JetBrains Mono", monospace',
    'font-size: 12px'
  ].join(';');

  bar.innerHTML = `
    <div style="display:flex;gap:6px;">
      <button type="button" id="pb-pass">PASS</button>
      <button type="button" id="pb-fail">FAIL</button>
      <button type="button" id="pb-replay">REPLAY</button>
    </div>
    <div style="display:flex;gap:6px;">
      <button type="button" id="pb-s1">S1</button>
      <button type="button" id="pb-s2">S2</button>
      <button type="button" id="pb-s3">S3</button>
      <button type="button" id="pb-s4">S4</button>
      <button type="button" id="pb-s5">S5</button>
    </div>
    <div>
      <label>Mode:
        <select id="pb-mode">
          <option value="full">FULL</option>
          <option value="fast">FAST</option>
        </select>
      </label>
    </div>
    <div>
      <label>Exit:
        <select id="pb-exit">
          <option value="mosaic">MOSAIC</option>
          <option value="shutter">SHUTTER</option>
          <option value="fade">FADE</option>
        </select>
      </label>
    </div>
    <div>
      <label>Reduce: <input type="checkbox" id="pb-reduce" /></label>
    </div>
  `;

  document.body.appendChild(bar);

  let isOpen = false;
  const toggle = () => {
    isOpen = !isOpen;
    bar.style.display = isOpen ? 'flex' : 'none';
    if (!isOpen && document.getElementById('password-input')) {
      document.getElementById('password-input').focus();
    }
  };

  toggleBtn.addEventListener('click', toggle);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey && e.shiftKey && e.key === 'D') || e.key === 'F9') {
      e.preventDefault();
      toggle();
    }
  });

  bar.querySelector('#pb-pass').addEventListener('click', () => {
    v3Audio.unlock();
    v3Audio.cancelPendingBootVoice();
    const cur = stateMachine.getState();
    if (cur === 'AUTH_SUCCESS' || cur === 'DISSOLVE' || cur === 'COMPLETE') {
      stateMachine.resetToStandby();
    }
    stateMachine.triggerPass();
  });

  bar.querySelector('#pb-fail').addEventListener('click', () => {
    v3Audio.unlock();
    v3Audio.cancelPendingBootVoice();
    stateMachine.triggerFail();
  });

  bar.querySelector('#pb-replay').addEventListener('click', () => {
    v3Audio.unlock();
    stateMachine.replay();
  });

  ['s1', 's2', 's3', 's4', 's5'].forEach((id, i) => {
    bar.querySelector(`#pb-${id}`).addEventListener('click', () => {
      v3Audio.unlock();
      stateMachine.jumpToShot(i + 1);
    });
  });

  const modeSel = bar.querySelector('#pb-mode');
  modeSel.value = config.pacing || 'full';
  modeSel.addEventListener('change', (e) => {
    stateMachine.setMode(e.target.value);
  });

  const exitSel = bar.querySelector('#pb-exit');
  exitSel.value = config.exitMode || 'mosaic';
  exitSel.addEventListener('change', (e) => {
    stateMachine.setExitMode(e.target.value);
  });

  const reduceChk = bar.querySelector('#pb-reduce');
  reduceChk.checked = Boolean(config.reducedMotion);
  reduceChk.addEventListener('change', (e) => {
    stateMachine.setReducedMotion(e.target.checked);
  });

  // Prevent focus stealing on buttons
  bar.addEventListener('mousedown', (e) => {
    if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') {
      e.preventDefault();
    }
  });

  return { toggle };
}
